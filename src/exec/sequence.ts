/**
 * The loop of one pipe level: runs the stages in order and stores each output under the step name. A
 * plain function step runs inline on the fast path; any other stage goes to the stage runner of the
 * engine. The loop goes on synchronously while stages return plain values, and the rest of the level
 * continues in one async loop after the first thenable. Layer: exec.
 */
import type { CompiledNode, NodeFn } from "../domain/node";
import { levelContext } from "./context";
import type { Driver } from "./driver";
import { fail } from "./failure";
import { isAborted, type Scope } from "./scope";
import type { Frame, Level } from "./state";
import { isThenable, type Maybe } from "./util";

/** Runs a stage that is not called inline (restore, gate, events, policy, checkpoint). */
export type StageRunner = (
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
) => Maybe<unknown>;

/** By index of a level: the function the fast path calls inline (a plain function step), or undefined. */
type InlineFns = readonly (NodeFn | undefined)[];

const inlineFns = new WeakMap<readonly CompiledNode[], InlineFns>();

/**
 * The inline functions of a level, worked out once per compiled level. The loop reads them from one array
 * instead of reading kind, fn and options from each node: every pipe that runs shares this loop, so those
 * reads would see every node shape (megamorphic) and slow the plainest step down.
 */
function inlineFnsOf(stages: readonly CompiledNode[]): InlineFns {
	let found = inlineFns.get(stages);
	if (!found) {
		found = stages.map((node) =>
			node.kind === "step" && node.options === undefined ? node.fn : undefined,
		);
		inlineFns.set(stages, found);
	}
	return found;
}

/**
 * Where a level stopped on a thenable: the stage, its index and what it returned. Created once per level, at
 * the first thenable: the rest of the level then runs in resume.
 */
class Suspension {
	constructor(
		readonly node: CompiledNode,
		readonly index: number,
		readonly pending: PromiseLike<unknown>,
		/** From a function step called inline: a rejection is not marked yet. */
		readonly inline: boolean,
	) {}
}

/** One pipe level: runs the stages from index from in order and returns the output of the last one. */
export function runSequence(
	d: Driver,
	f: Frame,
	stages: readonly CompiledNode[],
	level: Level,
	scope: Scope,
	from: number,
	stage: StageRunner,
): Maybe<unknown> {
	const fns = f.fast ? inlineFnsOf(stages) : undefined;
	const out = walk(d, f, stages, fns, level, scope, from, stage);
	return out instanceof Suspension
		? resume(d, f, stages, fns, level, scope, stage, out)
		: out;
}

/**
 * Runs stages from index from while they return plain values; stops with a Suspension at the first
 * thenable. Holds no closure, so that no iteration allocates a scope for captured bindings.
 */
function walk(
	d: Driver,
	f: Frame,
	stages: readonly CompiledNode[],
	fns: InlineFns | undefined,
	level: Level,
	scope: Scope,
	from: number,
	stage: StageRunner,
): unknown {
	let last: unknown;
	for (let index = from; index < stages.length; index++) {
		const node = stages[index];
		if (node === undefined) break;
		checkAbort(f, scope, node);
		const fn = inlineAt(f, fns, node, index);
		let out: unknown;
		if (fn !== undefined) {
			// callInline written out: JSC does not inline a function that holds a try, and this is the call of
			// every step on the fast path.
			try {
				out = fn(level.state, levelContext(f, node, scope.signal, level));
			} catch (error) {
				throw fail(f, error, node, 1, "step", scope);
			}
			if (isThenable(out)) {
				d.admitThenable(f, out, node, 1, "step", scope);
				return new Suspension(node, index, out, true);
			}
			// A function step: stored under its name, without store's check for a parallel group.
			level.state[node.name] = out;
			last = out;
			continue;
		}
		out = stage(d, f, node, level, scope);
		if (isThenable(out)) return new Suspension(node, index, out, false);
		store(level, node, out);
		last = out;
	}
	return last;
}

/**
 * The rest of a level after a stage returned a thenable, as one async loop that awaits each further
 * thenable in place: no promise nor suspension per stage, and no return to walk after each await.
 */
async function resume(
	d: Driver,
	f: Frame,
	stages: readonly CompiledNode[],
	fns: InlineFns | undefined,
	level: Level,
	scope: Scope,
	stage: StageRunner,
	at: Suspension,
): Promise<unknown> {
	let node = at.node;
	let out: unknown = at.pending;
	let inline = at.inline;
	for (let index = at.index; ; ) {
		if (isThenable(out)) {
			try {
				out = await out;
			} catch (error) {
				throw inline ? fail(f, error, node, 1, "step", scope) : error;
			}
		}
		store(level, node, out);
		index++;
		const next = index < stages.length ? stages[index] : undefined;
		if (next === undefined) return out;
		node = next;
		checkAbort(f, scope, node);
		const fn = inlineAt(f, fns, node, index);
		inline = fn !== undefined;
		out =
			fn !== undefined
				? callInline(d, f, fn, node, level, scope)
				: stage(d, f, node, level, scope);
	}
}

/** The signal is checked before every stage. */
function checkAbort(f: Frame, scope: Scope, node: CompiledNode): void {
	if (isAborted(scope))
		throw fail(f, scope.signal.reason, node, 1, "abort", scope);
}

/**
 * The function the fast path calls inline at index, if any. A sync run leaves an async node to the stage
 * runner, which refuses it (EsteiraError "sync-violation").
 */
function inlineAt(
	f: Frame,
	fns: InlineFns | undefined,
	node: CompiledNode,
	index: number,
): NodeFn | undefined {
	const fn = fns === undefined ? undefined : fns[index];
	return fn !== undefined && (f.mode === "async" || node.mode === "sync")
		? fn
		: undefined;
}

/**
 * Calls the function of a step inline, with the shared ctx of the level: a throw is marked here, a thenable
 * is admitted by the driver (its rejection is marked by whoever awaits it).
 */
function callInline(
	d: Driver,
	f: Frame,
	fn: NodeFn,
	node: CompiledNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	let out: unknown;
	try {
		out = fn(level.state, levelContext(f, node, scope.signal, level));
	} catch (error) {
		throw fail(f, error, node, 1, "step", scope);
	}
	if (isThenable(out)) d.admitThenable(f, out, node, 1, "step", scope);
	return out;
}

/** Puts the output of a stage in the state: under its name, or the branches of a parallel group. */
function store(level: Level, node: CompiledNode, out: unknown): void {
	if (node.kind === "parallel") Object.assign(level.state, out);
	else level.state[node.name] = out;
}
