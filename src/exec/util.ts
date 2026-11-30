/**
 * Small helpers of the executor. Layer: exec.
 * Maybe<T> is a value the engine may get now or later: chain() and tryChain() continue at once when it is
 * plain and only go through a promise when it is a thenable, so one walk serves the async and the sync
 * modes and a run without thenables never allocates a promise.
 */

/** A value now, or a thenable of it. */
export type Maybe<T> = T | PromiseLike<T>;

/** The outcome of a node that settles (a branch of a group with settle, an item of a map with settle). */
export type Settled =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly error: unknown };

export function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		((typeof value === "object" && value !== null) ||
			typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

function isPending<T>(value: Maybe<T>): value is PromiseLike<T> {
	return isThenable(value);
}

/** Calls next with the value: at once when it is plain, after it settles when it is a thenable. */
export function chain<T, R>(
	value: Maybe<T>,
	next: (value: T) => Maybe<R>,
): Maybe<R> {
	return isPending(value) ? Promise.resolve(value).then(next) : next(value);
}

/**
 * Runs work and hands its value to onValue or its error (thrown or rejected) to onError, synchronously
 * when work returns a plain value. Errors thrown by onValue do not reach onError.
 */
export function tryChain<T, R>(
	work: () => Maybe<T>,
	onValue: (value: T) => Maybe<R>,
	onError: (error: unknown) => Maybe<R>,
): Maybe<R> {
	let value: Maybe<T>;
	try {
		value = work();
	} catch (error) {
		return onError(error);
	}
	return isPending(value)
		? Promise.resolve(value).then(onValue, onError)
		: onValue(value);
}

/** Runs work and hands an error (thrown or rejected) to onError. */
export function recover<T>(
	work: () => Maybe<T>,
	onError: (error: unknown) => Maybe<T>,
): Maybe<T> {
	return tryChain(work, same, onError);
}

/** The identity, for a continuation that only waits. */
const same = <T>(value: T): T => value;

let counter = 0;

/** A run id: crypto.randomUUID() when available, else time, counter and random digits. */
export function newRunId(): string {
	const uuid = globalThis.crypto?.randomUUID;
	if (typeof uuid === "function") return uuid.call(globalThis.crypto);
	counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
	return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export const noop = (): void => {};
