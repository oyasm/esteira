/**
 * Retry and timeout of a node, for both modes. Retry: { times, delay?, when?, until? }, where times counts the
 * extra attempts (the total is times + 1); no retry after an abort, an error from the checkpoint or a
 * suspension (a wait without its signal). until(output) refuses an output: the attempt fails with
 * EsteiraError "unmet" (when does not filter it), which is retried like an error and rises once no attempt is
 * left.
 * Timeout: the attempt gets a child signal that aborts with EsteiraError "timeout", and the node rejects without
 * waiting for it; with settle, a retry starts only once the timed-out attempt has settled, so attempts never
 * overlap. A driver without timers (sync) refuses a timeout and retries at once.
 * Compensation: before the next attempt, the nodes with an undo that the failed attempt completed below the
 * node are undone, last first; a timed-out attempt that completes later is undone if the run fails
 * (compensate.ts). Layer: exec.
 */

import { EsteiraError } from "../domain/errors";
import type { CompiledNode } from "../domain/node";
import type { StepOptions } from "../types";
import { clearBelow } from "./checkpoint";
import { awaitLate, compensateBelow } from "./compensate";
import type { Driver } from "./driver";
import { closeScope, dropActive, emitRetry, emitStart } from "./emit";
import { fail } from "./failure";
import { childScope, isAborted, isClosed, type Scope } from "./scope";
import { type Frame, isFatal } from "./state";
import { isSuspension } from "./suspension";
import { chain, isThenable, type Maybe, noop, recover } from "./util";

export interface Policy {
	/** Extra attempts: the total is times + 1. */
	readonly times: number;
	/** Delay after the failed attempt (1-based); 0 means no wait. */
	readonly delay: (attempt: number) => number;
	readonly when: ((error: unknown) => boolean) | undefined;
	readonly until: ((output: unknown) => unknown) | undefined;
	readonly timeout: number | undefined;
	/** A retry after a timed-out attempt waits until that attempt settles. */
	readonly settle: true | undefined;
}

const policies = new WeakMap<object, Policy | null>();
const noDelay = () => 0;

/** The policy of a node, or undefined without retry and timeout. Cached per options object. */
export function policyOf(
	options: StepOptions<unknown, unknown> | undefined,
): Policy | undefined {
	if (!options) return undefined;
	const cached = policies.get(options);
	if (cached !== undefined) return cached ?? undefined;
	const { retry, timeout, timeoutSettle: settle } = options;
	let policy: Policy | null = null;
	if (retry !== undefined || timeout !== undefined) {
		const delay = retry?.delay;
		policy = Object.freeze({
			times: retry?.times ?? 0,
			delay:
				typeof delay === "function"
					? delay
					: typeof delay === "number" && delay > 0
						? () => delay
						: noDelay,
			when: retry?.when,
			until: retry?.until,
			timeout,
			settle,
		});
	}
	policies.set(options, policy);
	return policy ?? undefined;
}

/** What runWithPolicy reports to the node: the current attempt and its active token (for node:end). */
export interface Attempts {
	attempts: number;
	token: object | undefined;
}

/** Runs one attempt in the given scope. */
export type Attempt = (attempt: number, scope: Scope) => Maybe<unknown>;

/** The scope of attempt n: attempts after the first ignore restored values, and their old outputs go. */
function attemptScope(f: Frame, node: CompiledNode, scope: Scope, n: number) {
	if (n === 1) return scope;
	clearBelow(f, node);
	return childScope(scope, scope.signal, true);
}

/** Decides whether a failed attempt is retried; returns the delay, or undefined to give up. */
function retryDelay(
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	policy: Policy,
	n: number,
	error: unknown,
): number | undefined {
	if (
		isAborted(scope) ||
		isClosed(scope) ||
		isFatal(f, error) ||
		isSuspension(error)
	)
		return undefined;
	if (n > policy.times) return undefined;
	try {
		if (policy.when && !isUnmet(error, node) && !policy.when(error))
			return undefined;
		const delay = Number(policy.delay(n));
		return delay > 0 && Number.isFinite(delay) ? delay : 0;
	} catch (thrown) {
		throw fail(f, thrown, node, n, "step", scope);
	}
}

/**
 * Runs the attempts of a node. Emits node:start per attempt and node:retry between attempts; node:end is
 * left to the caller. Attempt 1 is not started again when the caller already holds its token (a when
 * emits node:start before calling its predicate).
 */
export function runWithPolicy(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	policy: Policy,
	input: unknown,
	attempt: Attempt,
	counter: Attempts,
): Maybe<unknown> {
	const timeout = d.timeout;
	const ms = policy.timeout;
	if (ms !== undefined && timeout === undefined)
		throw fail(f, noTimers(node), node, 1, "step", scope);
	const run = (n: number): Maybe<unknown> => {
		counter.attempts = n;
		if (isAborted(scope))
			throw fail(f, scope.signal.reason, node, n, "abort", scope);
		if (n > 1 || counter.token === undefined)
			counter.token = emitStart(f, scope, node, n, input);
		const s = attemptScope(f, node, scope, n);
		// The work of the attempt, kept so that a settling retry can wait for it after a timeout.
		let work: Maybe<unknown>;
		const timed = (inner: Scope) => {
			work = attempt(n, inner);
			return work;
		};
		return recover(
			() => {
				const out =
					ms === undefined || timeout === undefined
						? attempt(n, s)
						: timeout(f, node, s, ms, n, timed);
				const until = policy.until;
				return until === undefined
					? out
					: chain(out, (value) => {
							let accepted: unknown;
							try {
								accepted = until(value);
							} catch (thrown) {
								throw fail(f, thrown, node, n, "step", s);
							}
							if (accepted) return value;
							throw fail(
								f,
								new EsteiraError("unmet", { path: node.path, attempts: n }),
								node,
								n,
								"step",
								s,
							);
						});
			},
			(error) => {
				const delay = retryDelay(f, node, scope, policy, n, error);
				if (delay === undefined) throw error;
				const next = () => {
					const wait = timeout === undefined ? 0 : delay;
					emitRetry(f, scope, node, n, wait, error);
					dropActive(f, counter.token);
					counter.token = undefined;
					// The effects of the failed attempt are undone before the next one starts.
					return chain(compensateBelow(f, node), () =>
						wait === 0
							? run(n + 1)
							: chain(sleep(f, node, scope, n, wait), () => run(n + 1)),
					);
				};
				if (policy.settle && isThenable(work))
					return chain(settled(work, scope.signal), next);
				return next();
			},
		);
	};
	return run(1);
}

/** Whether error is the "unmet" this node raised for an output until refused (not one from a nested node). */
function isUnmet(error: unknown, node: CompiledNode): boolean {
	return (
		error instanceof EsteiraError &&
		error.code === "unmet" &&
		error.details.path === node.path
	);
}

/** The error of a timeout in a mode without timers (sync). */
const noTimers = (node: CompiledNode) =>
	new EsteiraError("sync-violation", { path: node.path, reason: "timeout" });

/**
 * Resolves once work settles (resolved or rejected), or as soon as signal aborts: an abort of the run does not
 * wait for a hung attempt, and the retry that follows sees the abort.
 */
function settled(
	work: PromiseLike<unknown>,
	signal: AbortSignal,
): Promise<void> {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const done = () => {
			signal.removeEventListener("abort", done);
			resolve();
		};
		signal.addEventListener("abort", done, { once: true });
		Promise.resolve(work).then(done, done);
	});
}

/** The wait before a retry; an abort during it ends the node with phase "abort". */
function sleep(
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	attempt: number,
	ms: number,
): Maybe<void> {
	return recover(
		() => f.clock.sleep(ms, scope.signal),
		(reason) => {
			throw fail(f, reason, node, attempt, "abort", scope);
		},
	);
}

/**
 * Runs work with a child signal that aborts with EsteiraError "timeout" after ms. On timeout it rejects at once,
 * without waiting for work; the active nodes inside end "aborted" and their late results are dropped.
 * The timer is released as soon as work settles.
 */
export function withTimeout(
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	ms: number,
	attemptNo: number,
	work: (scope: Scope) => Maybe<unknown>,
): Promise<unknown> {
	const ac = new AbortController();
	const onParent = () => ac.abort(scope.signal.reason);
	if (isAborted(scope)) ac.abort(scope.signal.reason);
	else scope.signal.addEventListener("abort", onParent, { once: true });
	const inner = childScope(scope, ac.signal);
	const timer = new AbortController();
	return new Promise<unknown>((resolve, reject) => {
		let settled = false;
		let result: unknown;
		const done = () => {
			settled = true;
			timer.abort();
			scope.signal.removeEventListener("abort", onParent);
		};
		f.clock.sleep(ms, timer.signal).then(() => {
			if (settled) return;
			const error = new EsteiraError("timeout", {
				path: node.path,
				timeout: ms,
			});
			done();
			closeScope(f, inner);
			if (isThenable(result)) awaitLate(f, node, result);
			ac.abort(error);
			reject(fail(f, error, node, attemptNo, "step", scope));
		}, noop);
		try {
			result = work(inner);
		} catch (error) {
			done();
			reject(error);
			return;
		}
		Promise.resolve(result).then(
			(value) => {
				if (settled) return;
				done();
				resolve(value);
			},
			(error) => {
				if (settled) return;
				done();
				reject(error);
			},
		);
	});
}
