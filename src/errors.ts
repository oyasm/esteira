/**
 * Errors raised by the executors, and the failure information of an error that made a run fail.
 * Errors from steps rise unwrapped, so instanceof keeps working; where a failure happened is kept aside,
 * in a WeakMap, and read with failureOf(error). The error object itself is never touched.
 */

/** Where a failure started. */
export type FailurePhase =
	/** The function of a step threw, a StepTimeout, or a SyncViolation of a step. */
	| "step"
	/** The from of a mounted pipe threw. */
	| "select"
	/** The selector of a strategy or the predicate of a when threw, or UnmatchedCase. */
	| "choice"
	/** The snapshot hook (onSnapshot, encode, decode) threw. */
	| "snapshot"
	/** The run signal was aborted. */
	| "abort";

/** Where and how a run failed, from failureOf(error). */
export interface FailureInfo {
	/** Name of the pipe whose run failed. */
	readonly pipe: string;
	/** Full path of the node where the failure started. */
	readonly path: string;
	/** Attempt of that node (1 without retry). */
	readonly attempt: number;
	readonly phase: FailurePhase;
	/** The last snapshot taken before the failure, when onSnapshot was given (0.2). */
	readonly snapshot?: unknown;
}

/** A step did not finish within its timeout. Its ctx.signal is aborted with this error as reason. */
export class StepTimeout extends Error {
	override readonly name = "StepTimeout";
	readonly path: string;
	readonly timeout: number;
	constructor(path: string, timeout: number) {
		super(`Step "${path}" timed out after ${timeout}ms`);
		this.path = path;
		this.timeout = timeout;
	}
}

/** A strategy selector returned a key with no case, and the strategy has no otherwise. */
export class UnmatchedCase extends Error {
	override readonly name = "UnmatchedCase";
	readonly path: string;
	readonly key: string;
	constructor(path: string, key: string) {
		super(`Strategy "${path}" has no case "${key}" and no otherwise`);
		this.path = path;
		this.key = key;
	}
}

const VIOLATIONS = {
	promise: "returned a promise in a sync pipe",
	timeout: "has a timeout, which a sync pipe does not support",
	"async-node": "is async and cannot run in a sync pipe",
} as const;

/**
 * Something async reached the sync executor: a step, from, selector, predicate, gate or snapshot hook
 * that returned a thenable ("promise"), a node with a timeout ("timeout") or an async node ("async-node").
 */
export class SyncViolation extends TypeError {
	override readonly name = "SyncViolation";
	readonly path: string;
	readonly reason: "promise" | "timeout" | "async-node";
	constructor(path: string, reason: SyncViolation["reason"]) {
		super(`Node "${path}" ${VIOLATIONS[reason]}`);
		this.path = path;
		this.reason = reason;
	}
}

const failures = new WeakMap<object, FailureInfo>();

const isObject = (value: unknown): value is object =>
	(typeof value === "object" && value !== null) || typeof value === "function";

/** @internal Records where an error made a run fail. The last call wins; primitives are ignored. */
export function markFailure(error: unknown, info: FailureInfo): void {
	if (isObject(error)) failures.set(error, info);
}

/**
 * Where and how a run failed: pipe, path, attempt and phase (and the last snapshot, with onSnapshot).
 * undefined for errors no run failed with, and for thrown primitives (throw "text").
 */
export function failureOf(error: unknown): FailureInfo | undefined {
	return isObject(error) ? failures.get(error) : undefined;
}
