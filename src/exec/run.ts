/**
 * The entry of a run, for both drivers: builds the frame and the first level, then walks the root pipe,
 * with run:start, run:end and the last snapshot on failure when anybody observes the run. A run that
 * suspended (a wait without its signal) ends with the snapshot of the suspension, run:end "suspended" and
 * EsteiraError "suspended". A run that failed first compensates the nodes it remembered (their undo, last
 * completed first, after the late work of closed scopes has settled) and takes its snapshot once more with the
 * undone nodes, then ends with run:end and the original error. Layer: exec.
 */
import { EsteiraError, failureOf, markFailure } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import type { WaitInfo } from "../domain/snapshot";
import {
	compensate,
	earlierFailures,
	remembered,
	settleLate,
} from "./compensate";
import type { Driver } from "./driver";
import { emitRunEnd, emitRunStart } from "./emit";
import { runAny } from "./engine";
import { attachSnapshot, snapshotUndone } from "./failure";
import type { AnyRunOptions, Internal } from "./hooks";
import { initialState, startIndex } from "./restore";
import { checkInput, checkOutput, hasOutputSchema } from "./schema";
import { runSequence } from "./sequence";
import { createFrame, EMPTY_TRAIL, type Frame, type Level } from "./state";
import { isSuspension } from "./suspension";
import { chain, type Maybe, tryChain } from "./util";

/**
 * Runs a compiled pipe. Throws or rejects with the original error of the failing node, unwrapped. The input
 * goes through the input schema of the pipe first (not on resume), before any event.
 */
export function run(
	d: Driver,
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
): Maybe<unknown> {
	if (internal?.resumed) return begin(d, pipe, input, options, internal);
	const startAt = internal?.startAt;
	return chain(
		checkInput(d, pipe, startAt ? startAt.state.input : input),
		(valid) => {
			if (!startAt) return begin(d, pipe, valid, options, internal);
			// runFrom: the validated input takes the place of the one in the state it starts with.
			(internal as Internal).startAt = {
				...startAt,
				state: { ...startAt.state, input: valid },
			};
			return begin(d, pipe, input, options, internal);
		},
	);
}

/** The run itself, from a valid input: the root pipe, then its output through the output schema. */
function begin(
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
	if (f.fast) return walk(d, f, level, from);
	return observed(d, f, level, from);
}

/** The stages of the root, then the output through the output schema of the pipe, when it has one. */
function walk(d: Driver, f: Frame, level: Level, from: number): Maybe<unknown> {
	const out = runSequence(
		d,
		f,
		f.pipe.root.stages,
		level,
		f.root,
		from,
		runAny,
	);
	if (!hasOutputSchema(f.pipe)) return out;
	return chain(out, (value) => checkOutput(d, f.pipe, value));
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
		() => walk(d, f, level, from),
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
 * The compensation of a failed run, once the pending checkpoints are done and the late work under closed scopes
 * has settled: the undos of the remembered nodes, whose failures (with those of earlier undos, by a retry) go
 * to failureOf(error).compensation, then the snapshot with the undone nodes. Nothing to do when nothing with an
 * undo completed.
 */
function compensateRun(f: Frame, error: unknown): Maybe<void> {
	if (f.done === undefined) return undefined;
	return chain(f.queue, () =>
		chain(settleLate(f), () => {
			const list = remembered(f);
			const earlier = earlierFailures(f);
			if (list.length === 0 && earlier === undefined) return undefined;
			return chain(compensate(f, list), ({ compensated, failed }) => {
				const info = failureOf(error);
				const compensation = earlier ? [...earlier, ...failed] : failed;
				if (info) markFailure(error, { ...info, compensation });
				// The trail changed (undone entries): the last snapshot no longer tells what is still done.
				if (compensated.length === 0 && earlier === undefined) return undefined;
				return snapshotUndone(f, compensated.at(-1) ?? "");
			});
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
