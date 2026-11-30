/**
 * Cancellation scopes: the run, a parallel branch, a timed attempt or a retried attempt. Layer: exec.
 * Closing a scope (which also ends its active nodes) lives in emit.ts, next to the events it emits.
 */

/** The signal of a run started without one: never aborts. */
export const NEVER_ABORTED: AbortSignal = new AbortController().signal;

export interface Scope {
	readonly signal: AbortSignal;
	readonly parent: Scope | undefined;
	/** Closed by a timeout or a failed sibling: nothing more from it is emitted, recorded or marked. */
	closed: boolean;
	/** Inside attempt 2 or later of a node: restored values and preset choices are ignored. */
	readonly noRestore: boolean;
}

export function childScope(
	parent: Scope,
	signal: AbortSignal,
	noRestore = parent.noRestore,
): Scope {
	return { signal, parent, closed: false, noRestore };
}

/**
 * True when the signal of the scope is aborted. A run without a signal checks it before every node, and
 * reading AbortSignal.aborted is a native call: the signal that never aborts is recognised first.
 */
export function isAborted(scope: Scope): boolean {
	return scope.signal !== NEVER_ABORTED && scope.signal.aborted;
}

/**
 * Calls listener once when the signal of the scope aborts; returns what stops listening. A scope whose signal
 * never aborts adds no listener.
 */
export function onAbort(scope: Scope, listener: () => void): () => void {
	const signal = scope.signal;
	if (signal === NEVER_ABORTED) return ignore;
	signal.addEventListener("abort", listener, { once: true });
	return () => signal.removeEventListener("abort", listener);
}

const ignore = (): void => {};

/** True when the scope or one of its ancestors was closed. */
export function isClosed(scope: Scope): boolean {
	for (let s: Scope | undefined = scope; s; s = s.parent)
		if (s.closed) return true;
	return false;
}

/** True when scope is ancestor or lies inside it. */
export function isWithin(scope: Scope, ancestor: Scope): boolean {
	for (let s: Scope | undefined = scope; s; s = s.parent)
		if (s === ancestor) return true;
	return false;
}
