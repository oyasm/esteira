/**
 * Cancellation scopes: the run, a parallel branch, a timed attempt or a retried attempt. Layer: exec.
 * Closing a scope (which also ends its active nodes) lives in emit.ts, next to the events it emits.
 */

export interface Scope {
	readonly signal: AbortSignal;
	readonly parent: Scope | undefined;
	/** Closed by a timeout or a failed sibling: nothing more from it is emitted, recorded or marked. */
	closed: boolean;
	/** Inside attempt 2 or later of a node: restored values and preset choices are ignored. */
	readonly noRestore: boolean;
	/** Inside a branch of an async parallel group, where siblings run at the same time. */
	readonly concurrent: boolean;
}

export function childScope(
	parent: Scope,
	signal: AbortSignal,
	noRestore = parent.noRestore,
): Scope {
	return {
		signal,
		parent,
		closed: false,
		noRestore,
		concurrent: parent.concurrent,
	};
}

/** The scope of a branch of an async parallel group. */
export function branchScope(parent: Scope, signal: AbortSignal): Scope {
	return { ...childScope(parent, signal), concurrent: true };
}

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
