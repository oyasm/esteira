/**
 * What a running node sees: its status vocabulary, the trail of finished nodes and the context every user
 * function receives. Layer: domain (types only, no runtime value).
 */

/**
 * The status of a node in a run: pending, running, or how it ended (restored: taken from a snapshot;
 * suspended: a wait without its signal, or a node holding one; undone: completed, then compensated by its
 * undo when the run failed).
 */
export type NodeStatus =
	| "pending"
	| "running"
	| "ok"
	| "error"
	| "aborted"
	| "timeout"
	| "skipped"
	| "restored"
	| "suspended"
	| "undone";

/** A node that finished in a run, in the order they finished. */
export interface TrailEntry {
	/** Full path of the node. */
	path: string;
	/** How it ended. */
	status: NodeStatus;
	/** Ms it took. */
	duration: number;
	/** Attempts it took (1 without retry). */
	attempts: number;
	/** Strategy: the case it chose. */
	choice?: string;
}

/** What every function of a node receives as its second argument. */
export interface Context<Parent> {
	/**
	 * Aborted when the run is aborted, the attempt times out, or a parallel sibling (or another map item)
	 * fails. Cooperative: Esteira cannot stop a function that ignores it. A step that starts a process must
	 * pass it on, so the abort reaches the process: `spawn(cmd, args, { signal: ctx.signal })` in Node,
	 * `spawn({ cmd, signal: ctx.signal })` from Bun's API; pair it with `timeout: { ms, settle: true }` so a
	 * retry does not start while the aborted process is still exiting.
	 */
	signal: AbortSignal;
	/** Attempt number, from 1. */
	attempt: number;
	/** Full path of the node. */
	path: string;
	/** Id of the run. */
	runId: string;
	/** Name of the innermost pipe running the node. */
	pipe: string;
	/** State of the pipe that mounts this one (the third generic of pipe()). */
	parent: Parent;
	/** Nodes already finished in this run, in order. */
	trail: readonly TrailEntry[];
	/**
	 * Inside a map item (its run, and the pipes it mounts): the index of the item in the list, from 0.
	 * Absent elsewhere.
	 */
	index?: number;
}
