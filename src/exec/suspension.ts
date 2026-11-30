/**
 * What a wait without its signal throws: not an error but the news that its branch is suspended. It travels
 * up like a failure (the level stops, the nodes holding it end "suspended") but is never retried, never kept as
 * the outcome of a settled branch, and never cancels the siblings of a group: they run to their end, and the
 * group passes the suspension on once they are done. The waits themselves are recorded in the frame
 * (Frame.suspended). Layer: exec.
 */
export class WaitSuspension {
	readonly name = "WaitSuspension";
}

/** True for what a suspended wait (or a node holding one) throws. */
export function isSuspension(value: unknown): value is WaitSuspension {
	return value instanceof WaitSuspension;
}
