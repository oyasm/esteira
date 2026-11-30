/**
 * What differs between the async and the sync modes, so that the engine walks the tree once. The engine
 * never awaits by itself: whatever may be async (a thenable from user code, a timeout, a branch group, a
 * checkpoint) goes through the driver, which returns a plain value or a thenable. Layer: exec.
 */

import type { FailurePhase } from "../domain/errors";
import type { CompiledNode, Mode, ParallelNode } from "../domain/node";
import type { CheckpointFn } from "./checkpoint";
import type { Scope } from "./scope";
import type { Frame, Level, State } from "./state";
import type { Maybe } from "./util";

/** Runs one parallel branch to its end (restore, gate, events, policy, checkpoint) and returns its output. */
export type BranchRunner = (
	node: CompiledNode,
	level: Level,
	scope: Scope,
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
	/** Whether the fast path of the sequence loop may call this function step inline. */
	inline(node: CompiledNode): boolean;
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
	/** The branches of a parallel group, merged into one object by branch name. */
	parallel(
		f: Frame,
		group: ParallelNode,
		level: Level,
		scope: Scope,
		runBranch: BranchRunner,
	): Maybe<State>;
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
