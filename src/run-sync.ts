/**
 * The sync executor: the same walk as the async one, as a loop without promises. Retry is immediate,
 * branches run in declaration order, the signal is checked between nodes, and anything async that reaches
 * it (a thenable from user code, a timeout, an async node) throws SyncViolation. Installs
 * runtime.executeSync when imported.
 */
import type { CompiledNode, CompiledPipe } from "./compile";
import { type FailurePhase, SyncViolation, UnmatchedCase } from "./errors";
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
import { runParallelSync } from "./parallel";
import { type Attempts, policyOf, runWithPolicySync } from "./policy";
import { type AnyRunOptions, type Internal, install } from "./runtime";

/** Runs a compiled pipe synchronously and returns its output. Throws the original error, unwrapped. */
export function executeSync(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
): unknown {
	const startAt = internal?.startAt;
	const f = createFrame(
		pipe,
		startAt ? startAt.state.input : input,
		options ?? {},
		internal,
		"sync",
	);
	const { state, from } = initialState(f, input, internal);
	const t0 = f.timed ? f.clock.now() : 0;
	emitRunStart(f);
	try {
		const level: Level = {
			state,
			parent: options?.parent,
			pipe: pipe.name,
		};
		const out = runSequence(f, pipe.root.stages ?? [], level, f.root, from);
		emitRunEnd(f, "ok", t0);
		return out;
	} catch (error) {
		attachSnapshot(f, error);
		emitRunEnd(f, f.root.signal.aborted ? "aborted" : "error", t0, error);
		throw error;
	}
}

/** Throws SyncViolation "promise" for a thenable, after silencing its rejection. */
function guard<T>(
	f: Frame,
	value: T,
	node: CompiledNode,
	attempt: number,
	phase: FailurePhase,
	scope: Scope,
): T {
	if (!isThenable(value)) return value;
	value.then(undefined, noop);
	throw fail(
		f,
		new SyncViolation(node.path, "promise"),
		node,
		attempt,
		phase,
		scope,
	);
}

function runSequence(
	f: Frame,
	stages: readonly CompiledNode[],
	level: Level,
	scope: Scope,
	from = 0,
): unknown {
	const state = level.state;
	let last: unknown;
	for (let i = from; i < stages.length; i++) {
		const node = stages[i] as CompiledNode;
		if (scope.signal.aborted)
			throw fail(f, scope.signal.reason, node, 1, "abort", scope);
		let out: unknown;
		if (
			f.fast &&
			node.fn !== undefined &&
			node.options === undefined &&
			node.mode === "sync"
		) {
			try {
				out = node.fn(state, levelContext(f, node, scope.signal, level));
			} catch (error) {
				throw fail(f, error, node, 1, "step", scope);
			}
			guard(f, out, node, 1, "step", scope);
			state[node.name] = out;
		} else {
			out = runNode(f, node, level, scope, node.kind !== "parallel");
			if (node.kind === "parallel") Object.assign(state, out as State);
			else state[node.name] = out;
		}
		last = out;
	}
	return last;
}

function runNode(
	f: Frame,
	original: CompiledNode,
	level: Level,
	scope: Scope,
	holds: boolean,
): unknown {
	const node = f.replace ? resolveNode(f, original) : original;
	if (holds && isRestored(f, scope, node)) return restoreNode(f, scope, node);
	if (f.gate) {
		let gate: unknown;
		try {
			gate = f.gate(node, level.state);
		} catch (error) {
			throw fail(f, error, node, 1, "step", scope);
		}
		guard(f, gate, node, 1, "step", scope);
	}
	if (scope.signal.aborted)
		throw fail(f, scope.signal.reason, node, 1, "abort", scope);
	if (node.mode !== "sync")
		throw fail(
			f,
			new SyncViolation(node.path, "async-node"),
			node,
			1,
			"step",
			scope,
		);
	const start = f.timed ? f.clock.now() : 0;
	const isWhen = node.kind === "when";
	const policy = policyOf(isWhen ? node.target?.options : node.options);
	const counter: Attempts = { attempts: 1, token: undefined };
	let out: unknown;
	try {
		if (isWhen) {
			counter.token = emitStart(f, scope, node, 1, level.state);
			if (!decideWhen(f, node, level, scope, 1)) {
				emitEnd(f, scope, node, counter.token, "skipped", 1, start);
				if (holds)
					updateOutputs(f, (outputs) => outputs.set(node.path, undefined));
				return undefined;
			}
			const target = node.target as CompiledNode;
			out = policy
				? runWithPolicySync(
						f,
						node,
						scope,
						policy,
						level.state,
						(n, s) => runTarget(f, target, level, s, n),
						counter,
						true,
					)
				: runTarget(f, target, level, scope, 1);
		} else if (policy) {
			out = runWithPolicySync(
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
			out = body(f, node, level, scope, 1);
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
		checkpointAfter(f, node, out, counter.attempts, scope);
	return out;
}

function body(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): unknown {
	switch (node.kind) {
		case "step":
		case "when":
			return runTarget(f, node, level, scope, attempt);
		case "pipe":
			return runNested(f, node, level, scope, attempt);
		case "strategy":
			return runStrategy(f, node, level, scope, attempt);
		case "parallel":
			return runParallelSync(f, node, level, scope, (branch, lvl, s) =>
				runNode(f, branch, lvl, s, true),
			);
	}
}

function runTarget(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): unknown {
	if (node.mode !== "sync")
		throw fail(
			f,
			new SyncViolation(node.path, "async-node"),
			node,
			attempt,
			"step",
			scope,
		);
	switch (node.kind) {
		case "step":
			if (node.fn) return callFn(f, node, node.fn, level, scope, attempt);
			return runTarget(f, node.target as CompiledNode, level, scope, attempt);
		case "when":
			if (!decideWhen(f, node, level, scope, attempt)) return undefined;
			return runTarget(f, node.target as CompiledNode, level, scope, attempt);
		default:
			return body(f, node, level, scope, attempt);
	}
}

function callFn(
	f: Frame,
	node: CompiledNode,
	fn: NonNullable<CompiledNode["fn"]>,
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
	return guard(f, result, node, attempt, "step", scope);
}

function runNested(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): unknown {
	let entry: unknown = level.state;
	if (node.select) {
		try {
			entry = node.select(
				level.state,
				newContext(f, node, attempt, scope.signal, level),
			);
		} catch (error) {
			throw fail(f, error, node, attempt, "select", scope);
		}
		guard(f, entry, node, attempt, "select", scope);
	}
	return runSequence(
		f,
		node.stages ?? [],
		{
			state: { input: entry },
			parent: level.state,
			pipe: node.pipe ?? level.pipe,
		},
		scope,
	);
}

function runStrategy(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): unknown {
	let key = presetCase(f, scope, node);
	if (key === undefined) {
		let value: unknown;
		try {
			value = (node.selector as NonNullable<CompiledNode["selector"]>)(
				level.state,
				newContext(f, node, attempt, scope.signal, level),
			);
		} catch (error) {
			throw fail(f, error, node, attempt, "choice", scope);
		}
		guard(f, value, node, attempt, "choice", scope);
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

function decideWhen(
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): boolean {
	if (presetWhen(f, scope, node)) return true;
	let ok: unknown;
	try {
		ok = (node.predicate as NonNullable<CompiledNode["predicate"]>)(
			level.state,
			newContext(f, node, attempt, scope.signal, level),
		);
	} catch (error) {
		throw fail(f, error, node, attempt, "choice", scope);
	}
	return Boolean(guard(f, ok, node, attempt, "choice", scope));
}

/** Calls the checkpoint (sync: a thenable is a SyncViolation). Its errors stop the run, phase "snapshot". */
function checkpointAfter(
	f: Frame,
	node: CompiledNode,
	out: unknown,
	attempts: number,
	scope: Scope,
): void {
	const checkpoint = f.checkpoint as NonNullable<Internal["checkpoint"]>;
	let snapshot: unknown;
	try {
		snapshot = checkpoint(checkpointPoint(f, node, out));
		if (isThenable(snapshot)) {
			snapshot.then(undefined, noop);
			throw new SyncViolation(node.path, "promise");
		}
	} catch (error) {
		f.fatal.add(error);
		throw fail(f, error, node, attempts, "snapshot", scope);
	}
	f.lastSnapshot = snapshot;
}

install({ executeSync });
