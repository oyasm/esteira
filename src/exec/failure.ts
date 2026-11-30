/**
 * Failure marking: where an error started (pipe, path, attempt, phase), the status a failing node ends
 * with, and the last snapshot attached to the error. Errors are marked, never wrapped. Layer: exec.
 */

import {
	EsteiraError,
	type FailurePhase,
	failureOf,
	markFailure,
} from "../domain/errors";
import type { CompiledNode } from "../domain/node";
import { isAborted, isClosed, type Scope } from "./scope";
import type { Frame } from "./state";
import { isSuspension } from "./suspension";

/** The status a node ends with when it fails with error. */
export function statusOf(
	error: unknown,
	node: CompiledNode,
	signal: AbortSignal,
): "error" | "aborted" | "timeout" | "suspended" {
	if (isSuspension(error)) return "suspended";
	if (
		error instanceof EsteiraError &&
		error.code === "timeout" &&
		error.details.path === node.path
	)
		return "timeout";
	return signal.aborted ? "aborted" : "error";
}

/**
 * Marks where error started and returns it, for `throw fail(...)`. Nothing is marked from a closed scope
 * (a late failure of a cancelled branch must not overwrite the failure that cancelled it). An error that
 * is the reason of the aborted scope signal is marked with phase "abort".
 */
export function fail(
	f: Frame,
	error: unknown,
	node: CompiledNode,
	attempt: number,
	phase: FailurePhase,
	scope: Scope,
): unknown {
	if (!isClosed(scope)) {
		markFailure(error, {
			pipe: f.pipe.name,
			path: node.path,
			attempt,
			phase:
				phase !== "snapshot" &&
				isAborted(scope) &&
				error === scope.signal.reason
					? "abort"
					: phase,
		});
	}
	return error;
}

/** Puts the last snapshot in failureOf(error).snapshot (0.2). */
export function attachSnapshot(f: Frame, error: unknown): void {
	if (!f.checkpoint || f.lastSnapshot === undefined) return;
	const info = failureOf(error);
	if (info) markFailure(error, { ...info, snapshot: f.lastSnapshot });
}
