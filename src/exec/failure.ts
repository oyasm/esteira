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
import { EMPTY_TRAIL, type Frame } from "./state";
import { isSuspension } from "./suspension";
import { chain, type Maybe, noop, recover } from "./util";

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

/**
 * After the compensation of a failed run: the snapshot taken once more, with the "undone" entries in its trail,
 * handed to onSnapshot as the last one and kept for failureOf(error).snapshot, so that neither cancel nor
 * resume of it undoes those nodes again. What this checkpoint throws is dropped (the run fails with its own
 * error), and the snapshot before it stays. last: the path of the last undo.
 */
export function snapshotUndone(f: Frame, last: string): Maybe<void> {
	const checkpoint = f.checkpoint;
	if (!checkpoint) return undefined;
	const point = {
		runId: f.runId,
		pipe: f.pipe,
		input: f.input,
		completed: last,
		outputs: f.outputs ?? new Map(),
		trail: f.trail ?? EMPTY_TRAIL,
	};
	return recover(
		() =>
			chain(checkpoint(point), (snapshot) => {
				if (snapshot !== undefined) f.lastSnapshot = snapshot;
			}),
		noop,
	);
}

/** Puts the last snapshot in failureOf(error).snapshot (0.2). */
export function attachSnapshot(f: Frame, error: unknown): void {
	if (!f.checkpoint || f.lastSnapshot === undefined) return;
	const info = failureOf(error);
	if (info) markFailure(error, { ...info, snapshot: f.lastSnapshot });
}
