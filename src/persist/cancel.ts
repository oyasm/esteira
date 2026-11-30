/**
 * pipe.cancel(snapshot): compensates the run of a snapshot without running any step. The snapshot is checked as
 * resume checks it, then the undo of each completed node it holds (compensations.ts) runs, last completed first.
 * Observers see the cancel as a run of the snapshot's runId: run:start (resumed: true, as it carries on that
 * run), node:undo per undo, and run:end "ok", or "error" with the first failed undo. Async pipes reject (never
 * throw); sync pipes throw, and their undos must be synchronous.
 *
 * Layer: persist
 */
import type { CompensationFailure } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import { systemClock } from "../exec/clock";
import {
	type Compensation,
	compensate,
	type UndoEnv,
} from "../exec/compensate";
import type { AnyRunOptions, Prepare } from "../exec/hooks";
import { chain } from "../exec/util";
import type { PipeEvent } from "../types";
import { doneOf } from "./compensations";
import { validateMarked } from "./resume";

/** pipe.cancel: the paths undone and the undos that failed (a promise of them in an async pipe). */
export type Cancel = (
	pipe: CompiledPipe,
	snapshot: unknown,
	options?: AnyRunOptions,
) => unknown;

/** Builds cancel over the prepare of the composition root, which makes the sink of the observers. */
export function createCancel(prepare: Prepare): Cancel {
	return (pipe, snapshot, options = {}) => {
		const go = () => cancelWith(prepare, pipe, snapshot, options);
		if (pipe.mode === "sync") return go();
		try {
			return Promise.resolve(go());
		} catch (error) {
			return Promise.reject(error);
		}
	};
}

function cancelWith(
	prepare: Prepare,
	pipe: CompiledPipe,
	snapshot: unknown,
	options: AnyRunOptions,
): unknown {
	const data = validateMarked(pipe, snapshot);
	const { sink } = prepare(pipe, {
		observers: options.observers,
		capture: options.capture,
	});
	const env: UndoEnv = {
		mode: pipe.mode,
		runId: data.runId,
		clock: options.clock ?? systemClock,
		sink,
		trail: undefined,
	};
	const start = env.clock.now();
	sink?.emit({
		type: "run:start",
		runId: env.runId,
		pipe: pipe.name,
		mode: pipe.mode,
		resumed: true,
		at: start,
	});
	return chain(
		compensate(env, doneOf(pipe, data, options.parent)),
		(result: Compensation) => {
			emitCancelEnd(env, pipe.name, start, result.failed);
			return { compensated: result.compensated, failed: result.failed };
		},
	);
}

/** run:end of a cancel: "ok" when every undo succeeded, else "error" with the first failure. */
function emitCancelEnd(
	env: UndoEnv,
	pipe: string,
	start: number,
	failed: readonly CompensationFailure[],
): void {
	const sink = env.sink;
	if (!sink) return;
	const at = env.clock.now();
	const first = failed[0];
	const event: Extract<PipeEvent, { type: "run:end" }> = {
		type: "run:end",
		runId: env.runId,
		pipe,
		status: first ? "error" : "ok",
		duration: at - start,
		at,
	};
	if (first) event.error = first.error;
	sink.emit(event);
}
