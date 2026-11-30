/**
 * pipe.cancel(snapshot): compensates the run of a snapshot without running any step. The snapshot is checked as
 * resume checks it, then the undo of each completed node it holds (compensations.ts) runs, last completed first,
 * with node:undo for the observers of the options. Async pipes reject (never throw); sync pipes throw, and
 * their undos must be synchronous.
 *
 * Layer: persist
 */
import type { CompiledPipe } from "../domain/node";
import { systemClock } from "../exec/clock";
import { type Compensation, compensate } from "../exec/compensate";
import type { AnyRunOptions, Prepare } from "../exec/hooks";
import { chain } from "../exec/util";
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
	const env = {
		mode: pipe.mode,
		runId: data.runId,
		clock: options.clock ?? systemClock,
		sink,
		trail: undefined,
	};
	return chain(
		compensate(env, doneOf(pipe, data, options.parent)),
		(result: Compensation) => ({
			compensated: result.compensated,
			failed: result.failed,
		}),
	);
}
