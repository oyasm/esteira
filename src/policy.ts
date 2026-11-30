/**
 * Retry and timeout of a node. Retry: { times, delay?, when? }, where times counts the extra attempts
 * (the total is times + 1); no retry after an abort or an error from the checkpoint. Timeout: the attempt
 * gets a child signal that aborts with StepTimeout, and the node rejects without waiting for it.
 */
import type { CompiledNode } from "./domain/node";
import { StepTimeout, SyncViolation } from "./errors";
import {
	childScope,
	clearBelow,
	closeScope,
	dropActive,
	emitRetry,
	emitStart,
	type Frame,
	fail,
	isClosed,
	noop,
	type Scope,
} from "./frame";
import type { StepOptions } from "./types";

export interface Policy {
	/** Extra attempts: the total is times + 1. */
	readonly times: number;
	/** Delay after the failed attempt (1-based); 0 means no wait. */
	readonly delay: (attempt: number) => number;
	readonly when: ((error: unknown) => boolean) | undefined;
	readonly timeout: number | undefined;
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
	const { retry, timeout } = options;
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
			timeout,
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
export type Attempt = (attempt: number, scope: Scope) => unknown;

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
	if (scope.signal.aborted || isClosed(scope) || f.fatal.has(error))
		return undefined;
	if (n > policy.times) return undefined;
	try {
		if (policy.when && !policy.when(error)) return undefined;
		const delay = Number(policy.delay(n));
		return delay > 0 && Number.isFinite(delay) ? delay : 0;
	} catch (thrown) {
		throw fail(f, thrown, node, n, "step", scope);
	}
}

/**
 * Async retry and timeout. Emits node:start per attempt (except the first when first is true, already
 * emitted by the caller) and node:retry between attempts; node:end is left to the caller.
 */
export async function runWithPolicy(
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	policy: Policy,
	input: unknown,
	attempt: Attempt,
	counter: Attempts,
	first = false,
): Promise<unknown> {
	for (let n = 1; ; n++) {
		counter.attempts = n;
		if (scope.signal.aborted)
			throw fail(f, scope.signal.reason, node, n, "abort", scope);
		if (n > 1 || !first) counter.token = emitStart(f, scope, node, n, input);
		const s = attemptScope(f, node, scope, n);
		try {
			return policy.timeout === undefined
				? await attempt(n, s)
				: await withTimeout(f, node, s, policy.timeout, n, (inner) =>
						attempt(n, inner),
					);
		} catch (error) {
			const delay = retryDelay(f, node, scope, policy, n, error);
			if (delay === undefined) throw error;
			emitRetry(f, scope, node, n, delay, error);
			dropActive(f, counter.token);
			counter.token = undefined;
			if (delay > 0) {
				try {
					await f.clock.sleep(delay, scope.signal);
				} catch (reason) {
					throw fail(f, reason, node, n, "abort", scope);
				}
			}
		}
	}
}

/** Sync retry: attempts follow each other at once, delay is ignored. A timeout is a SyncViolation. */
export function runWithPolicySync(
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	policy: Policy,
	input: unknown,
	attempt: Attempt,
	counter: Attempts,
	first = false,
): unknown {
	if (policy.timeout !== undefined)
		throw fail(
			f,
			new SyncViolation(node.path, "timeout"),
			node,
			1,
			"step",
			scope,
		);
	for (let n = 1; ; n++) {
		counter.attempts = n;
		if (scope.signal.aborted)
			throw fail(f, scope.signal.reason, node, n, "abort", scope);
		if (n > 1 || !first) counter.token = emitStart(f, scope, node, n, input);
		const s = attemptScope(f, node, scope, n);
		try {
			return attempt(n, s);
		} catch (error) {
			if (retryDelay(f, node, scope, policy, n, error) === undefined)
				throw error;
			emitRetry(f, scope, node, n, 0, error);
			dropActive(f, counter.token);
			counter.token = undefined;
		}
	}
}

/**
 * Runs work with a child signal that aborts with StepTimeout after ms. On timeout it rejects at once,
 * without waiting for work; the active nodes inside end "aborted" and their late results are dropped.
 * The timer is released as soon as work settles.
 */
export function withTimeout(
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	ms: number,
	attemptNo: number,
	work: (scope: Scope) => unknown,
): Promise<unknown> {
	const ac = new AbortController();
	const onParent = () => ac.abort(scope.signal.reason);
	if (scope.signal.aborted) ac.abort(scope.signal.reason);
	else scope.signal.addEventListener("abort", onParent, { once: true });
	const inner = childScope(scope, ac.signal);
	const timer = new AbortController();
	return new Promise<unknown>((resolve, reject) => {
		let settled = false;
		const done = () => {
			settled = true;
			timer.abort();
			scope.signal.removeEventListener("abort", onParent);
		};
		f.clock.sleep(ms, timer.signal).then(() => {
			if (settled) return;
			const error = new StepTimeout(node.path, ms);
			done();
			closeScope(f, inner);
			ac.abort(error);
			reject(fail(f, error, node, attemptNo, "step", scope));
		}, noop);
		let result: unknown;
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
