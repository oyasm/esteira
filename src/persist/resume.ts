/**
 * resume (0.2): validates a snapshot against the pipe, decodes its values and runs the rest of the run.
 * Completed nodes are skipped as "restored" (by presence in Internal.restored), the case a strategy had
 * chosen and the target of a when in progress are kept (Internal.choices), and the run keeps the runId of
 * the snapshot. The checks live in validate-snapshot.ts, the plan in restore-plan.ts. The completed nodes of the
 * snapshot that have an undo are handed to the run (compensations.ts), so a resumed run that fails compensates
 * them too. The payloads of the signals go through the validate of their waits before anything runs
 * (signals.ts): a refused signal rejects resume with the error of validate and the snapshot stays valid.
 *
 * Layer: persist
 */

import { EsteiraError, failureOf, markFailure } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import { execute } from "../exec/driver-async";
import { executeSync } from "../exec/driver-sync";
import type { AnyRunOptions, Internal, Prepare } from "../exec/hooks";
import { analyze } from "../exec/state";
import { chain } from "../exec/util";
import type { SnapshotData } from "../types";
import { doneOf } from "./compensations";
import { restorePlan } from "./restore-plan";
import {
	admitSignals,
	type Signals,
	signalsOf,
	takeAdmitted,
	waitingOf,
} from "./signals";
import { createCheckpoint } from "./snapshot";
import { createSuspend } from "./suspend";
import { validateSnapshot } from "./validate-snapshot";

/**
 * resume: validates the snapshot, decodes it and runs the rest with the runId of the snapshot
 * (unless options.runId is given). Async pipes reject (never throw); sync pipes throw. A signal whose
 * validate throws (or rejects) refuses them all: resume rejects with that error, marked phase "signal",
 * before any step runs. extra: more hooks
 * for the run (tests pass a sink here).
 */
export type Resume = (
	pipe: CompiledPipe,
	snapshot: unknown,
	options?: AnyRunOptions,
	extra?: Internal,
) => unknown;

/** Builds resume over the prepare of the composition root (the sink and checkpoint factories are not persist's). */
export function createResume(prepare: Prepare): Resume {
	return (pipe, snapshot, options = {}, extra) =>
		resumeWith(prepare, pipe, snapshot, options, extra);
}

/** Validates the snapshot; a mismatch is marked phase "snapshot" before it is thrown. */
export function validateMarked(
	pipe: CompiledPipe,
	snapshot: unknown,
): SnapshotData {
	return validateResume(pipe, snapshot, undefined).data;
}

/**
 * Validates the snapshot and resolves the signals against its waits; a mismatch is marked phase "snapshot"
 * before it is thrown.
 */
function validateResume(
	pipe: CompiledPipe,
	snapshot: unknown,
	signals: unknown,
): { data: SnapshotData; signals: ReadonlyMap<string, unknown> | undefined } {
	try {
		const data = validateSnapshot(pipe, snapshot);
		return { data, signals: signalsOf(data, signals) };
	} catch (error) {
		const path =
			error instanceof EsteiraError && error.code === "snapshot-mismatch"
				? (error.details.path ?? "")
				: "";
		markFailure(error, {
			pipe: pipe.name,
			path,
			attempt: 0,
			phase: "snapshot",
		});
		throw error;
	}
}

/** Runs the rest of the run; restored nodes take no snapshot, so until a step completes the last one is the resumed one. */
function runRest(
	prepare: Prepare,
	pipe: CompiledPipe,
	data: SnapshotData,
	signals: Signals | undefined,
	options: AnyRunOptions,
	extra: Internal | undefined,
): unknown {
	const plan = restorePlan(pipe, data, options.rerun);
	const runOptions: AnyRunOptions = {
		...options,
		runId: options.runId ?? data.runId,
	};
	const hooks: Internal = {
		restored: plan.restored,
		choices: plan.choices,
		resumed: true,
	};
	if (plan.counts.size > 0) hooks.counts = plan.counts;
	if (signals) hooks.signals = signals;
	const waiting = waitingOf(data);
	if (waiting) hooks.waiting = waiting;
	if (options.compensate !== false && analyze(pipe).undos)
		hooks.compensations = doneOf(pipe, data, options.parent);
	const checkpoint = createCheckpoint(pipe, runOptions, plan.seed);
	if (checkpoint) hooks.checkpoint = checkpoint;
	const suspend = createSuspend(pipe, runOptions, plan.seed);
	if (suspend) hooks.suspend = suspend;
	const internal = prepare(pipe, runOptions, { ...hooks, ...extra });
	const snapshots = typeof options.onSnapshot === "function";
	const keep = (error: unknown): never => {
		const info = failureOf(error);
		if (snapshots && info && info.snapshot === undefined)
			markFailure(error, { ...info, snapshot: data });
		throw error;
	};
	if (pipe.mode === "sync") {
		try {
			return executeSync(pipe, data.input, runOptions, internal);
		} catch (error) {
			return keep(error);
		}
	}
	return execute(pipe, data.input, runOptions, internal).then(undefined, keep);
}

function resumeWith(
	prepare: Prepare,
	pipe: CompiledPipe,
	snapshot: unknown,
	options: AnyRunOptions,
	extra?: Internal,
): unknown {
	const go = (): unknown => {
		const { data, signals } = validateResume(pipe, snapshot, options.signals);
		if (!signals)
			return runRest(prepare, pipe, data, undefined, options, extra);
		const admitted =
			takeAdmitted(options.signals) ?? admitSignals(pipe, signals);
		return chain(admitted, (outputs) =>
			runRest(prepare, pipe, data, outputs, options, extra),
		);
	};
	if (pipe.mode === "sync") return go();
	try {
		return go();
	} catch (error) {
		return Promise.reject(error);
	}
}
