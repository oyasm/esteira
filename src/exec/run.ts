/**
 * The entry of a run, for both drivers: builds the frame and the first level, then walks the root pipe,
 * with run:start, run:end and the last snapshot on failure when anybody observes the run. A run that
 * suspended (a wait without its signal) ends with the snapshot of the suspension, run:end "suspended" and
 * EsteiraError "suspended". A run that failed first compensates the nodes it remembered (their undo, last
 * completed first), then ends with run:end and the original error. Layer: exec.
 */
import { EsteiraError, failureOf, markFailure } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import type { WaitInfo } from "../domain/snapshot";
import { compensate } from "./compensate";
import type { Driver } from "./driver";
import { emitRunEnd, emitRunStart } from "./emit";
import { runAny } from "./engine";
import { attachSnapshot } from "./failure";
import type { AnyRunOptions, Internal } from "./hooks";
import { initialState, startIndex } from "./restore";
import { runSequence } from "./sequence";
import { createFrame, EMPTY_TRAIL, type Frame, type Level } from "./state";
import { isSuspension } from "./suspension";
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
	const from = startIndex(f, internal);
	const level: Level = {
		state: initialState(f, input, internal),
		parent: options?.parent,
		pipe: pipe.name,
	};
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
		() => runSequence(d, f, f.pipe.root.stages, level, f.root, from, runAny),
		// After the pending checkpoints: f.queue never rejects (its calls are marked and settled to it).
		(out) =>
			chain(f.queue, () => {
				emitRunEnd(f, "ok", t0);
				return out;
			}),
		(error) => {
			if (isSuspension(error)) return suspended(f, t0);
			return chain(compensateRun(f, error), () => {
				attachSnapshot(f, error);
				emitRunEnd(f, f.root.signal.aborted ? "aborted" : "error", t0, error);
				throw error;
			});
		},
	);
}

/**
 * The compensation of a failed run, once the pending checkpoints are done: the undos of the remembered nodes,
 * whose failures go to failureOf(error).compensation. Nothing to do when nothing with an undo completed.
 */
function compensateRun(f: Frame, error: unknown): Maybe<void> {
	const done = f.done;
	if (done === undefined || done.size === 0) return undefined;
	return chain(f.queue, () =>
		chain(compensate(f, done.values()), ({ failed }) => {
			const info = failureOf(error);
			if (info) markFailure(error, { ...info, compensation: failed });
		}),
	);
}

/**
 * The end of a suspended run, once the pending checkpoints are done: the snapshot of the suspension (handed to
 * onSnapshot too), run:end "suspended", and EsteiraError "suspended" with the snapshot and the waits. An error
 * of onSnapshot here fails the run instead, marked phase "snapshot" at the first wait.
 */
function suspended(f: Frame, t0: number): Maybe<never> {
	const waits = f.suspended ?? new Map();
	const infos: WaitInfo[] = [...waits].map(([path, wait]) => ({
		path,
		...wait,
	}));
	const suspend = f.suspend;
	return chain(f.queue, () =>
		tryChain(
			() => {
				if (!suspend)
					throw new TypeError("esteira: this run cannot build a snapshot");
				return suspend({
					runId: f.runId,
					input: f.input,
					outputs: f.outputs ?? new Map(),
					trail: f.trail ?? EMPTY_TRAIL,
					suspended: waits,
				});
			},
			(snapshot) => {
				emitRunEnd(f, "suspended", t0);
				throw new EsteiraError("suspended", { snapshot, waits: infos });
			},
			(error) => {
				markFailure(error, {
					pipe: f.pipe.name,
					path: infos[0]?.path ?? "",
					attempt: 1,
					phase: "snapshot",
				});
				emitRunEnd(f, "error", t0, error);
				throw error;
			},
		),
	);
}
