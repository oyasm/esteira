/**
 * The entry of a run, for both drivers: builds the frame and the first level, then walks the root pipe,
 * with run:start, run:end and the last snapshot on failure when anybody observes the run. Layer: exec.
 */
import type { CompiledPipe } from "../domain/node";
import type { AnyRunOptions, Internal } from "../runtime";
import type { Driver } from "./driver";
import { emitRunEnd, emitRunStart } from "./emit";
import { runAny } from "./engine";
import { attachSnapshot } from "./failure";
import { initialState } from "./restore";
import { runSequence } from "./sequence";
import { createFrame, type Frame, type Level } from "./state";
import { chain, type Maybe, tryChain } from "./util";

/** Runs a compiled pipe. Throws or rejects with the original error of the failing node, unwrapped. */
export function run(
	d: Driver,
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
): Maybe<unknown> {
	const startAt = internal?.startAt;
	const f = createFrame(
		pipe,
		startAt ? startAt.state.input : input,
		options ?? {},
		internal,
		d.mode,
	);
	const { state, from } = initialState(f, input, internal);
	const level: Level = { state, parent: options?.parent, pipe: pipe.name };
	// Fast path: no sink and no checkpoint, so nothing to report around the run.
	if (f.fast)
		return runSequence(d, f, pipe.root.stages, level, f.root, from, runAny);
	return observed(d, f, level, from);
}

/** A run with events, trail or checkpoints: run:start, run:end and the last snapshot on failure. */
function observed(
	d: Driver,
	f: Frame,
	level: Level,
	from: number,
): Maybe<unknown> {
	const t0 = f.timed ? f.clock.now() : 0;
	emitRunStart(f);
	return tryChain(
		() =>
			chain(
				runSequence(d, f, f.pipe.root.stages, level, f.root, from, runAny),
				(out) => chain(f.queue, () => out),
			),
		(out) => {
			emitRunEnd(f, "ok", t0);
			return out;
		},
		(error) => {
			attachSnapshot(f, error);
			emitRunEnd(f, f.root.signal.aborted ? "aborted" : "error", t0, error);
			throw error;
		},
	);
}
