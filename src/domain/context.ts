/**
 * What a running node sees: its status vocabulary, the trail of finished nodes and the context every user
 * function receives. Layer: domain (types only, no runtime value).
 */

/** The status of a node in a run: pending, running, or how it ended (restored: taken from a snapshot). */
export type NodeStatus =
	| "pending"
	| "running"
	| "ok"
	| "error"
	| "aborted"
	| "timeout"
	| "skipped"
	| "restored";

export interface TrailEntry {
	path: string;
	status: NodeStatus;
	duration: number;
	attempts: number;
	choice?: string;
}

export interface Context<Parent> {
	signal: AbortSignal;
	attempt: number;
	path: string;
	runId: string;
	/** Name of the innermost pipe running the node. */
	pipe: string;
	/** State of the pipe that mounts this one (the third generic of pipe()). */
	parent: Parent;
	/** Nodes already finished in this run, in order. */
	trail: readonly TrailEntry[];
}
