/**
 * The executor, written once for both modes: the lifecycle of a node (replace, restore, gate, events,
 * policy, checkpoint), between the level loop of sequence.ts and the work by kind of kinds.ts. Values that may be
 * async are Maybe<T> and go through chain(), which continues at once when nothing is a thenable: the sync
 * mode never allocates a promise, and the async fast path awaits only when a step returns a thenable.
 * What differs between the modes comes from the Driver. Layer: exec.
 * chain() rather than generators yielding effects: a generator per node would allocate on every node of
 * both modes, while chain() costs nothing when no value is a thenable.
 */
import {
	type CompiledNode,
	optionsOf,
	outcomeOf,
	type WhenNode,
} from "../domain/node";
import type { StepOptions } from "../types";
import { withAround } from "./around";
import { callUser, decideWhen } from "./call";
import { updateOutputs } from "./checkpoint";
import { remember } from "./compensate";
import type { Driver } from "./driver";
import { emitEnd, emitStart } from "./emit";
import { fail, statusOf } from "./failure";
import { body, type Runners, runTarget, type Work } from "./kinds";
import { type Attempt, type Attempts, policyOf, runWithPolicy } from "./policy";
import { isRestored, restoreNode } from "./restore";
import { isAborted, isClosed, type Scope } from "./scope";
import { type Frame, isFatal, type Level, resolveNode } from "./state";
import { isSuspension } from "./suspension";
import { chain, isThenable, type Maybe, type Settled, tryChain } from "./util";

const runners: Runners = {
	any: runAny,
	stage: runStage,
	unrecorded: runUnrecorded,
	settled: runSettled,
};

/** The attempts of one node, and whether it ended "skipped" (a when whose predicate said no). */
interface NodeRun extends Attempts {
	skipped: boolean;
}

/** A stage of a level that is not called inline: a parallel group or a node that holds its output. */
export function runAny(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	return node.kind === "parallel"
		? runUnrecorded(d, f, node, level, scope)
		: runStage(d, f, node, level, scope);
}

/** A node whose output enters a state (a stage or a branch): restored on resume, checkpointed after. */
function runStage(
	d: Driver,
	f: Frame,
	original: CompiledNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	const node = resolveNode(f, original);
	if (outcomeOf(node)) return runSettled(d, f, node, level, scope);
	if (isRestored(f, scope, node)) return restoreNode(f, scope, node);
	const counter: NodeRun = { attempts: 1, token: undefined, skipped: false };
	const run = runNode(d, f, node, level, scope, counter);
	// Without a checkpoint there are no outputs to record: the output passes as it is, with no continuation.
	const checkpoint = f.checkpoint;
	if (checkpoint === undefined) return run;
	return chain(run, (out) => {
		if (counter.skipped)
			updateOutputs(f, (outputs) => outputs.set(node.path, undefined));
		else if (!isClosed(scope))
			return chain(
				d.checkpoint(f, checkpoint, node, out, counter.attempts, scope),
				() => out,
			);
		return out;
	});
}

/**
 * A node whose outcome enters a state (a branch of a group with settle, or a { run, settle: true } node):
 * { ok: true, value } when it ends
 * ok or skipped, { ok: false, error } when it fails, in both cases checkpointed. The node still ends
 * "error" in the trail and the events; its siblings go on. An abort of the run, an error of the checkpoint and
 * a suspension (a wait inside the branch) are not outcomes: they still stop the run.
 */
function runSettled(
	d: Driver,
	f: Frame,
	original: CompiledNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	const node = resolveNode(f, original);
	if (isRestored(f, scope, node)) return restoreNode(f, scope, node);
	const counter: NodeRun = { attempts: 1, token: undefined, skipped: false };
	const keep = (outcome: Settled) => {
		if (!f.checkpoint || isClosed(scope)) return outcome;
		return chain(
			d.checkpoint(f, f.checkpoint, node, outcome, counter.attempts, scope),
			() => outcome,
		);
	};
	return tryChain(
		() => runNode(d, f, node, level, scope, counter),
		(value) => keep({ ok: true, value }),
		(error) => {
			if (
				isAborted(scope) ||
				isClosed(scope) ||
				isFatal(f, error) ||
				isSuspension(error)
			)
				throw error;
			return keep({ ok: false, error });
		},
	);
}

/**
 * A node whose output is not recorded under its own path: a parallel group (each branch records its own)
 * or the case a strategy chose (the strategy records it). No restore and no checkpoint.
 */
function runUnrecorded(
	d: Driver,
	f: Frame,
	original: CompiledNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	const counter: NodeRun = { attempts: 1, token: undefined, skipped: false };
	return runNode(d, f, resolveNode(f, original), level, scope, counter);
}

/** The gate, then the node with its events: node:start per attempt and the one node:end. */
function runNode(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	counter: NodeRun,
): Maybe<unknown> {
	const gate = f.gate;
	if (!gate) return startNode(d, f, node, level, scope, counter);
	return chain(
		callUser(d, f, node, 1, "step", scope, () => gate(node, level.state)),
		() => startNode(d, f, node, level, scope, counter),
	);
}

function startNode(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	counter: NodeRun,
): Maybe<unknown> {
	if (isAborted(scope))
		throw fail(f, scope.signal.reason, node, 1, "abort", scope);
	d.admitNode(f, node, 1, scope);
	const start = f.timed ? f.clock.now() : 0;
	// tryChain written out: every node outside the fast path comes here, and this saves it a closure.
	let work: Maybe<unknown>;
	try {
		work = d.pace(nodeWork(d, f, node, level, scope, counter, start));
	} catch (error) {
		throw endFailed(f, scope, node, counter, start, error);
	}
	if (!isThenable(work))
		return endCompleted(f, scope, node, level, counter, start, work);
	return Promise.resolve(work).then(
		(out) => endCompleted(f, scope, node, level, counter, start, out),
		(error) => {
			throw endFailed(f, scope, node, counter, start, error);
		},
	);
}

/** The end of a node that completed (unless a when skipped it, which ended it already): node:end "ok". */
function endCompleted(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	level: Level,
	counter: NodeRun,
	start: number,
	out: unknown,
): unknown {
	if (!counter.skipped) {
		const { token, attempts } = counter;
		emitEnd(f, scope, node, token, "ok", attempts, start, out);
		remember(f, scope, node, level, out);
	}
	return out;
}

/** The end of a node that failed: node:end with the status of the error, which it returns to be thrown. */
function endFailed(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	counter: NodeRun,
	start: number,
	error: unknown,
): unknown {
	const status = statusOf(error, node, scope.signal);
	const { token, attempts } = counter;
	emitEnd(f, scope, node, token, status, attempts, start, undefined, error);
	return error;
}

/** The attempts of a node: through its policy when it has one. */
function nodeWork(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	counter: NodeRun,
	start: number,
): Maybe<unknown> {
	if (node.kind === "when")
		return runWhen(d, f, node, level, scope, counter, start);
	return attempts(
		d,
		f,
		node,
		optionsOf(node),
		level,
		scope,
		counter,
		body,
		node,
	);
}

/**
 * Runs the attempts of a node, each one the work of subject (the node itself, or the target of a when):
 * through its policy when it has one, else once. Attempt 1 is not started again when the caller already
 * holds its token (a when emits node:start before its predicate). Without a policy nor an around hook the
 * one attempt is called directly, with no closure.
 */
function attempts(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	options: StepOptions | undefined,
	level: Level,
	scope: Scope,
	counter: NodeRun,
	work: Work,
	subject: CompiledNode,
): Maybe<unknown> {
	const policy = policyOf(options);
	if (policy === undefined && f.around === undefined) {
		counter.token ??= emitStart(f, scope, node, 1, level.state);
		return work(runners, d, f, subject, level, scope, 1);
	}
	const attempt: Attempt = (n, s) => work(runners, d, f, subject, level, s, n);
	const wrapped = withAround(d, f, node, level, attempt);
	if (policy)
		return runWithPolicy(
			d,
			f,
			node,
			scope,
			f.noRetry ? { ...policy, times: 0 } : policy,
			level.state,
			wrapped,
			counter,
		);
	counter.token ??= emitStart(f, scope, node, 1, level.state);
	return wrapped(1, scope);
}

/** A when: node:start, the predicate once, then the target under the policy of the target. */
function runWhen(
	d: Driver,
	f: Frame,
	node: WhenNode,
	level: Level,
	scope: Scope,
	counter: NodeRun,
	start: number,
): Maybe<unknown> {
	counter.token = emitStart(f, scope, node, 1, level.state);
	return chain(decideWhen(d, f, node, level, scope, 1), (ok) => {
		if (!ok) {
			counter.skipped = true;
			emitEnd(f, scope, node, counter.token, "skipped", 1, start);
			return undefined;
		}
		const target = node.target;
		return attempts(
			d,
			f,
			node,
			optionsOf(target),
			level,
			scope,
			counter,
			runTarget,
			target,
		);
	});
}
