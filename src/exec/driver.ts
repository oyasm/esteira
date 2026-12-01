/**
 * What differs between the async and the sync modes, so that the engine walks the tree once. The engine
 * never awaits by itself: whatever may be async (a thenable from user code, a timeout, a branch group, a
 * checkpoint) goes through the driver, which returns a plain value or a thenable. Layer: exec.
 */

import type { FailurePhase } from "../domain/errors";
import type { CompiledNode, Mode } from "../domain/node";
import type { CheckpointFn } from "./checkpoint";
import type { Group } from "./parallel";
import type { Scope } from "./scope";
import type { Frame } from "./state";
import type { Maybe } from "./util";

/**
 * Runs one member of a group (a parallel branch, a map item) to its end (restore, gate, events, policy,
 * checkpoint) in the scope given, and returns its output. results holds the output of every member that is
 * done, by index (a branch with needs reads the ones it needs from it); it is the group's own array, not a copy.
 */
export type MemberRunner = (
	member: CompiledNode,
	index: number,
	scope: Scope,
	results: readonly unknown[],
) => Maybe<unknown>;

/** Runs work under a deadline of ms, in a child scope that the timeout closes. */
export type TimeoutRunner = (
	f: Frame,
	node: CompiledNode,
	scope: Scope,
	ms: number,
	attempt: number,
	work: (scope: Scope) => Maybe<unknown>,
) => Promise<unknown>;

export interface Driver {
	readonly mode: Mode;
	/**
	 * The work of a node outside the inline fast path, before its node:end. Async makes it settle on a
	 * later microtask, as the promise-based walk did: an abort right after run() stops before the next
	 * node, and concurrent runs and parallel branches interleave node by node.
	 */
	pace<T>(value: Maybe<T>): Maybe<T>;
	/** Throws (marked) when node cannot run in this mode. */
	admitNode(f: Frame, node: CompiledNode, attempt: number, scope: Scope): void;
	/**
	 * Accepts a thenable returned by user code (a function, gate, select, selector or predicate), which
	 * the engine then waits for, or throws (marked): sync throws EsteiraError "sync-violation" "promise".
	 */
	admitThenable(
		f: Frame,
		value: PromiseLike<unknown>,
		node: CompiledNode,
		attempt: number,
		phase: FailurePhase,
		scope: Scope,
	): void;
	/**
	 * Runs an attempt under policy.timeout; its presence also means that a retry waits its delay. Undefined in a mode without timers (sync): a timeout is refused with
	 * EsteiraError "sync-violation" "timeout" and a retry follows at once, ignoring its delay.
	 */
	readonly timeout: TimeoutRunner | undefined;
	/** The members of a group (parallel branches, map items), with the result of each in order. */
	group(
		f: Frame,
		group: Group,
		scope: Scope,
		run: MemberRunner,
	): Maybe<unknown[]>;
	/** The checkpoint after a node that entered a state completed. */
	checkpoint(
		f: Frame,
		checkpoint: CheckpointFn,
		node: CompiledNode,
		out: unknown,
		attempts: number,
		scope: Scope,
	): Maybe<void>;
}
