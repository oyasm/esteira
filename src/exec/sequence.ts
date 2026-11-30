/**
 * The loop of one pipe level: runs the stages in order and stores each output under the step name. A
 * plain function step runs inline on the fast path; any other stage goes to the stage runner of the
 * engine. The loop goes on synchronously while stages return plain values, and the rest of the level
 * continues in one async loop after the first thenable. Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import { levelContext } from "./context";
import type { Driver } from "./driver";
import { fail } from "./failure";
import type { Scope } from "./scope";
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

/** Where a level stopped on a thenable: the stage, its index and what it returned. */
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
	const out = walk(d, f, stages, level, scope, from, stage, undefined);
	return out instanceof Suspension
		? resume(d, f, stages, level, scope, stage, out)
		: out;
}

/**
 * The rest of a level after a stage returned a thenable, as one loop: each further thenable is awaited
 * here instead of nesting a promise per stage.
 */
async function resume(
	d: Driver,
	f: Frame,
	stages: readonly CompiledNode[],
	level: Level,
	scope: Scope,
	stage: StageRunner,
	first: Suspension,
): Promise<unknown> {
	for (let at = first; ; ) {
		let value: unknown;
		try {
			value = await at.pending;
		} catch (error) {
			throw at.inline ? fail(f, error, at.node, 1, "step", scope) : error;
		}
		store(level, at.node, value);
		const next = walk(d, f, stages, level, scope, at.index + 1, stage, value);
		if (!(next instanceof Suspension)) return next;
		at = next;
	}
}

/**
 * Runs stages from index from while they return plain values; stops with a Suspension at the first
 * thenable. Holds no closure, so that no iteration allocates a scope for captured bindings.
 */
function walk(
	d: Driver,
	f: Frame,
	stages: readonly CompiledNode[],
	level: Level,
	scope: Scope,
	from: number,
	stage: StageRunner,
	last: unknown,
): unknown {
	for (
		let index = from, node = stages[index];
		node !== undefined;
		node = stages[++index]
	) {
		if (scope.signal.aborted)
			throw fail(f, scope.signal.reason, node, 1, "abort", scope);
		let out: Maybe<unknown>;
		if (
			f.fast &&
			node.kind === "step" &&
			node.fn !== undefined &&
			node.options === undefined &&
			d.inline(node)
		) {
			try {
				out = node.fn(level.state, levelContext(f, node, scope.signal, level));
			} catch (error) {
				throw fail(f, error, node, 1, "step", scope);
			}
			if (isThenable(out)) {
				d.admitThenable(f, out, node, 1, "step", scope);
				return new Suspension(node, index, out, true);
			}
		} else {
			out = stage(d, f, node, level, scope);
			if (isThenable(out)) return new Suspension(node, index, out, false);
		}
		store(level, node, out);
		last = out;
	}
	return last;
}

/** Puts the output of a stage in the state: under its name, or the branches of a parallel group. */
function store(level: Level, node: CompiledNode, out: unknown): void {
	if (node.kind === "parallel") Object.assign(level.state, out);
	else level.state[node.name] = out;
}
