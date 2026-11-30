/**
 * What engine.signal does before it claims a run: finds the run and the wait a signal targets, picks the
 * version of the pipe that goes on with it (versions.ts), checks its snapshot against that pipe (as resume
 * would, migrating it) and admits the payload through the validate of that wait, so
 * that a snapshot the pipe cannot resume, or a refused signal, rejects and writes nothing (the run stays
 * suspended, at the same revision). Layer: durable.
 */
import { compiledOf } from "../declare/pipe";
import { EsteiraError } from "../domain/errors";
import type { SnapshotData } from "../domain/snapshot";
import { validateMarked } from "../persist/resume";
import { admitAhead, signalsOf } from "../persist/signals";
import type { RunRecord, RunStore } from "./ports";
import type { SignalTarget } from "./protocol";
import type { DurablePipe } from "./turn";
import { type PipeTable, pipeFor } from "./versions";

/** A suspended run a signal targets, and what to resume it with. */
export interface SignalTurn {
	readonly record: RunRecord;
	/** The pipe that resumes the run (see pipeFor). */
	readonly pipe: DurablePipe;
	/** The version of pipe. */
	readonly version: string;
	/** The snapshot the run is suspended with, validated against pipe. */
	readonly snapshot: SnapshotData;
	/** options.signals of the resume, already admitted: resume does not validate it again. */
	readonly signals: Readonly<Record<string, unknown>>;
}

/** The run a signal targets, by token or by runId. @throws EsteiraError "conflict" (reason "missing"). */
async function targetOf(
	store: RunStore,
	target: SignalTarget,
): Promise<RunRecord> {
	if ("token" in target) {
		const record = await store.findWait(target.token);
		if (record) return record;
		throw new EsteiraError("conflict", {
			reason: "missing",
			runId: "",
			token: target.token,
		});
	}
	const record = await store.get(target.runId);
	if (record) return record;
	throw new EsteiraError("conflict", {
		reason: "missing",
		runId: target.runId,
	});
}

/**
 * Reads the run a signal targets, checks it waits there, validates its snapshot against the pipe and admits
 * the payload, writing nothing.
 * @throws EsteiraError "conflict" (no such run or token, or the run is not suspended), "snapshot-mismatch"
 * (reason "signal": the run does not wait at that path or token; any other reason: the pipe cannot resume
 * its snapshot, failureOf phase "snapshot"), or what the validate of the wait threw (failureOf phase "signal").
 */
export async function admitSignal(
	store: RunStore,
	pipes: PipeTable,
	target: SignalTarget,
	payload: unknown,
): Promise<SignalTurn> {
	const record = await targetOf(store, target);
	if (record.status !== "suspended" || !record.snapshot)
		throw new EsteiraError("conflict", {
			reason: "status",
			runId: record.runId,
			status: record.status,
		});
	const key = "token" in target ? target.token : target.path;
	const wait = record.waits.find((w) => w.token === key || w.path === key);
	if (!wait)
		throw new EsteiraError("snapshot-mismatch", {
			reason: "signal",
			path: key,
		});
	const { pipe, version } = pipeFor(pipes, record);
	const compiled = compiledOf(pipe);
	// Validated before the payload: the validate of a wait must not run against a snapshot of another structure.
	const snapshot = validateMarked(compiled, record.snapshot);
	const signals = { [key]: payload };
	const byPath =
		signalsOf(snapshot, signals) ?? new Map([[wait.path, payload]]);
	await admitAhead(compiled, signals, byPath);
	return { record, pipe, version, snapshot, signals };
}
