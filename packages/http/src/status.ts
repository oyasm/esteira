/**
 * Maps a Reply of type "error" to an HTTP status, and builds error replies for failures that never reached
 * the engine (a bad body, a body too large, a network failure). Layer: http
 */
import type { Reply } from "./types";

type ErrorReply = Extract<Reply, { type: "error" }>;

/** The error reply for a failure of the HTTP layer itself; carries a name and a message, never a stack. */
export function errorReply(name: string, message: string): ErrorReply {
	return { type: "error", error: { name, message } };
}

/**
 * The status of a reply: 200 for any reply but an error; for an error, 404 (a conflict "missing"), 409 (a
 * conflict "revision" or "status"), 422 ("snapshot-mismatch"), 400 ("invalid-spec" or a TypeError, such as an
 * unknown pipe) and 500 for the rest.
 */
export function statusOf(reply: Reply): number {
	if (reply.type !== "error") return 200;
	const { name, code, details } = reply.error;
	if (code === "conflict") return conflictStatus(details);
	if (code === "snapshot-mismatch") return 422;
	if (code === "invalid-spec" || name === "TypeError") return 400;
	return 500;
}

function conflictStatus(details: unknown): number {
	const reason =
		typeof details === "object" && details !== null && "reason" in details
			? details.reason
			: undefined;
	return reason === "missing" ? 404 : 409;
}
