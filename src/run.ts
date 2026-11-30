/**
 * The async executor. Walks the compiled tree: a loop per pipe level that awaits each stage and stores its
 * output under the step name. Without sink, gate, checkpoint, restore, replace and functions that declare
 * ctx, plain function steps run inline (the fast path): no object per node beyond the entry in the state,
 * and an await only when a step returns a thenable. Installs runtime.execute when imported.
 */
import {
	type CompiledNode,
	type CompiledPipe,
	type NodeFn,
	optionsOf,
	type PipeNode,
	type StrategyNode,
	type WhenNode,
} from "./domain/node";
import { UnmatchedCase } from "./errors";
import {
	attachSnapshot,
	checkpointPoint,
	chooseCase,
	createFrame,
	emitChoice,
	emitEnd,
	emitRunEnd,
	emitRunStart,
	emitStart,
	type Frame,
	fail,
	initialState,
	isClosed,
	isRestored,
	isThenable,
	type Level,
	levelContext,
	newContext,
	noop,
	presetCase,
	presetWhen,
	resolveNode,
	restoreNode,
	type Scope,
	type State,
	skipUnchosen,
	statusOf,
	updateOutputs,
} from "./frame";
import { runParallel } from "./parallel";
import { type Attempts, policyOf, runWithPolicy } from "./policy";
import {
	type AnyRunOptions,
	type Checkpoint,
	type Internal,
	install,
} from "./runtime";

/** Runs a compiled pipe. Rejects with the original error of the failing node, unwrapped. */
export function execute(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
): Promise<unknown> {
	let f: Frame;
	let level: Level;
	let from: number;
	try {
		const startAt = internal?.startAt;
		f = createFrame(
			pipe,
			startAt ? startAt.state.input : input,
			options ?? {},
			internal,
			"async",
		);
		const initial = initialState(f, input, internal);
		from = initial.from;
		level = { state: initial.state, parent: options?.parent, pipe: pipe.name };
	} catch (error) {
		return Promise.reject(error);
	}
	// Fast path: no sink and no checkpoint, so nothing to report around the run.
	if (f.fast)
		return runSequence(f, pipe.root.stages ?? [], level, f.root, from);
	return observed(f, level, from);
}

/** A run with events, trail or checkpoints: run:start, run:end and the last snapshot on failure. */
async function observed(
	f: Frame,
	level: Level,
	from: number,
): Promise<unknown> {
	const t0 = f.timed ? f.clock.now() : 0;
	emitRunStart(f);
	try {
		const out = await runSequence(
			f,
			f.pipe.root.stages ?? [],
			level,
			f.root,
			from,
		);
		if (f.queue) await f.queue;
		emitRunEnd(f, "ok", t0);
		return out;
	} catch (error) {
		attachSnapshot(f, error);
		emitRunEnd(f, f.root.signal.aborted ? "aborted" : "error", t0, error);
		throw error;
	}
}

/** One pipe level: runs the stages in order and returns the output of the last one. */
async function runSequence(
	f: Frame,
	stages: readonly CompiledNode[],
	level: Level,
	scope: Scope,
	from = 0,
): Promise<unknown> {
	const state = level.state;
	let last: unknown;
	for (let i = from; i < stages.length; i++) {
		const node = stages[i];
		if (node === undefined) continue;
		if (scope.signal.aborted)
			throw fail(f, scope.signal.reason, node, 1, "abort", scope);
		let out: unknown;
		if (
			f.fast &&
			node.kind === "step" &&
			node.fn !== undefined &&
			node.options === undefined
		) {
			try {
				out = node.fn(state, levelContext(f, node, scope.signal, level));
				if (isThenable(out)) out = await out;
			} catch (error) {
				throw fail(f, error, node, 1, "step", scope);
			}
			state[node.name] = out;
		} else {
			out = await runNode(f, node, level, scope, node.kind !== "parallel");
			if (node.kind === "parallel") Object.assign(state, out as State);
			else state[node.name] = out;
		}
		last = out;
	}
	return last;
}

/**
 * Runs a node with everything around it: replace, restore, gate, node:start per attempt, policy, the one
 * node:end, and the checkpoint. holds: the output enters a state (a stage or a branch, not a case).
 */
async function runNode(
	f: Frame,
	original: CompiledNode,
	level: Level,
	scope: Scope,
	holds: boolean,
): Promise<unknown> {
	const node = f.replace ? resolveNode(f, original) : original;
	if (holds && isRestored(f, scope, node)) return restoreNode(f, scope, node);
	if (f.gate) {
		try {
			const gate = f.gate(node, level.state);
			if (isThenable(gate)) await gate;
		} catch (error) {
			throw fail(f, error, node, 1, "step", scope);
		}
	}
	if (scope.signal.aborted)
		throw fail(f, scope.signal.reason, node, 1, "abort", scope);
	const start = f.timed ? f.clock.now() : 0;
	const isWhen = node.kind === "when";
	const policy = policyOf(
		node.kind === "when" ? optionsOf(node.target) : optionsOf(node),
	);
	const counter: Attempts = { attempts: 1, token: undefined };
	let out: unknown;
	try {
		if (isWhen) {
			counter.token = emitStart(f, scope, node, 1, level.state);
			if (!(await decideWhen(f, node, level, scope, 1))) {
				emitEnd(f, scope, node, counter.token, "skipped", 1, start);
				if (holds)
					updateOutputs(f, (outputs) => outputs.set(node.path, undefined));
				return undefined;
			}
			const target = node.target;
			out = policy
				? await runWithPolicy(
						f,
						node,
						scope,
						policy,
						level.state,
						(n, s) => runTarget(f, target, level, s, n),
						counter,
						true,
					)
				: await runTarget(f, target, level, scope, 1);
		} else if (policy) {
			out = await runWithPolicy(
				f,
				node,
				scope,
				policy,
				level.state,
				(n, s) => body(f, node, level, s, n),
				counter,
			);
		} else {
			counter.token = emitStart(f, scope, node, 1, level.state);
			out = await body(f, node, level, scope, 1);
		}
	} catch (error) {
		emitEnd(
			f,
			scope,
			node,
			counter.token,
			statusOf(error, node, scope.signal),
			counter.attempts,
			start,
			undefined,
			error,
		);
		throw error;
	}
	emitEnd(f, scope, node, counter.token, "ok", counter.attempts, start, out);
	if (holds && f.checkpoint && !isClosed(scope))
		await checkpointAfter(f, node, out, counter.attempts, scope);
	return out;
}

/** The work of a node, by kind, for one attempt. */
function body(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): unknown {
	switch (node.kind) {
		case "step":
			return runTarget(f, node, level, scope, attempt);
		case "pipe":
			return runNested(f, node, level, scope, attempt);
		case "strategy":
			return runStrategy(f, node, level, scope, attempt);
		case "when":
			return runTarget(f, node, level, scope, attempt);
		case "parallel":
			return runParallel(f, node, level, scope, (branch, lvl, s) =>
				runNode(f, branch, lvl, s, true),
			);
	}
}

/**
 * Runs a node as the body of another one, without events of its own: the function of a step, the pipe
 * of { run: pipe }, the target of a when.
 */
async function runTarget(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Promise<unknown> {
	switch (node.kind) {
		case "step":
			if (node.fn) return callFn(f, node, node.fn, level, scope, attempt);
			return runTarget(f, node.target, level, scope, attempt);
		case "when":
			if (!(await decideWhen(f, node, level, scope, attempt))) return undefined;
			return runTarget(f, node.target, level, scope, attempt);
		default:
			return body(f, node, level, scope, attempt);
	}
}

function callFn(
	f: Frame,
	node: CompiledNode,
	fn: NodeFn,
	level: Level,
	scope: Scope,
	attempt: number,
): unknown {
	let result: unknown;
	try {
		result = fn(level.state, newContext(f, node, attempt, scope.signal, level));
	} catch (error) {
		throw fail(f, error, node, attempt, "step", scope);
	}
	if (!isThenable(result)) return result;
	return Promise.resolve(result).then(undefined, (error) => {
		throw fail(f, error, node, attempt, "step", scope);
	});
}

/** A mounted pipe: a new state { input } each time (so a retry starts clean); ctx.parent is the outer state. */
async function runNested(
	f: Frame,
	node: PipeNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Promise<unknown> {
	let entry: unknown = level.state;
	if (node.select) {
		try {
			entry = node.select(
				level.state,
				newContext(f, node, attempt, scope.signal, level),
			);
			if (isThenable(entry)) entry = await entry;
		} catch (error) {
			throw fail(f, error, node, attempt, "select", scope);
		}
	}
	return runSequence(
		f,
		node.stages,
		{
			state: { input: entry },
			parent: level.state,
			pipe: node.pipe ?? level.pipe,
		},
		scope,
	);
}

async function runStrategy(
	f: Frame,
	node: StrategyNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Promise<unknown> {
	let key = presetCase(f, scope, node);
	if (key === undefined) {
		let value: unknown;
		try {
			value = node.selector(
				level.state,
				newContext(f, node, attempt, scope.signal, level),
			);
			if (isThenable(value)) value = await value;
		} catch (error) {
			throw fail(f, error, node, attempt, "choice", scope);
		}
		key = typeof value === "string" ? value : String(value);
	}
	const chosen = chooseCase(node, key);
	if (!chosen)
		throw fail(
			f,
			new UnmatchedCase(node.path, key),
			node,
			attempt,
			"choice",
			scope,
		);
	emitChoice(f, scope, node, key);
	skipUnchosen(f, scope, node, chosen);
	return runNode(f, chosen, level, scope, false);
}

async function decideWhen(
	f: Frame,
	node: WhenNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Promise<boolean> {
	if (presetWhen(f, scope, node)) return true;
	try {
		let ok: unknown = node.predicate(
			level.state,
			newContext(f, node, attempt, scope.signal, level),
		);
		if (isThenable(ok)) ok = await ok;
		return Boolean(ok);
	} catch (error) {
		throw fail(f, error, node, attempt, "choice", scope);
	}
}

/**
 * Calls the checkpoint after a node completed, one call at a time. An error from it stops the run: it is
 * marked with phase "snapshot" and the path of the node, and never retried.
 */
function checkpointAfter(
	f: Frame,
	node: CompiledNode,
	out: unknown,
	attempts: number,
	scope: Scope,
): Promise<void> {
	const checkpoint = f.checkpoint as NonNullable<Internal["checkpoint"]>;
	const call = async () => {
		try {
			const point: Checkpoint = checkpointPoint(f, node, out);
			let snapshot = checkpoint(point);
			if (isThenable(snapshot)) snapshot = await snapshot;
			f.lastSnapshot = snapshot;
		} catch (error) {
			f.fatal.add(error);
			throw fail(f, error, node, attempts, "snapshot", scope);
		}
	};
	const done = (f.queue ?? Promise.resolve()).then(call);
	f.queue = done.then(noop, noop);
	return done;
}

install({ execute });
