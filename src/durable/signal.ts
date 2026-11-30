/**
 * What engine.signal does before it claims a run: finds the run a signal targets, picks the version of the
 * pipe that goes on with it (versions.ts), checks its snapshot against that pipe (as resume would, migrating
 * it), finds the wait in that checked snapshot and admits the payload through the validate of that wait, so
 * that a snapshot the pipe cannot resume, or a refused signal, rejects and writes nothing (the run stays
 * suspended, at the same revision). The wait is looked up in the migrated snapshot, since a migration may
 * rename or move it; an old path (one the stored record waits at) still reaches its wait through its token
 * while the migrated snapshot keeps that token. Layer: durable.
 */
import { compiledOf } from "../declare/pipe";
import { EsteiraError } from "../domain/errors";
import type { SnapshotData } from "../domain/snapshot";
import { validateMarked } from "../persist/resume";
import { admitAhead } from "../persist/signals";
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
	/** options.signals of the resume, by the path of the wait in snapshot, already admitted: resume does not validate it again. */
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
 * The path of the wait a signal key names in the snapshot the run goes on with: the key itself, or the path
 * with that token; failing both, the token the stored record waits with at that (old) path, when the
 * snapshot still waits on it. A migration may rename a wait: its new path, its token and its old path all
 * reach it. @throws EsteiraError "snapshot-mismatch" (reason "signal") when nothing waits there.
 */
function waitPathOf(
	record: RunRecord,
	snapshot: SnapshotData,
	key: string,
): string {
	const suspended = snapshot.suspended ?? {};
	const byToken = (token: string) =>
		Object.keys(suspended).find((path) => suspended[path]?.token === token);
	if (Object.hasOwn(suspended, key)) return key;
	const old = record.waits.find((w) => w.path === key)?.token;
	const path = byToken(key) ?? (old === undefined ? undefined : byToken(old));
	if (path !== undefined) return path;
	throw new EsteiraError(
		"snapshot-mismatch",
		{ reason: "signal", path: key },
		`esteira: run "${record.runId}" does not wait at the path or token "${key}"`,
	);
}

/**
 * Reads the run a signal targets, validates its snapshot against the pipe (migrating it), finds the wait and
 * admits the payload, writing nothing.
 * @throws EsteiraError "conflict" (no such run or token, or the run is not suspended), "snapshot-mismatch"
 * (the pipe cannot resume its snapshot, failureOf phase "snapshot", checked first; reason "signal": the
 * checked snapshot does not wait at that path or token), what a migration threw (failureOf phase
 * "snapshot"), or what the validate of the wait threw (failureOf phase "signal").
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
	const { pipe, version } = pipeFor(pipes, record);
	const compiled = compiledOf(pipe);
	// Validated (and migrated) before the wait is looked up: a migration may rename it, and the validate of
	// a wait must not run against a snapshot of another structure.
	const snapshot = validateMarked(compiled, record.snapshot);
	const key = "token" in target ? target.token : target.path;
	const path = waitPathOf(record, snapshot, key);
	const signals = { [path]: payload };
	await admitAhead(compiled, signals, new Map([[path, payload]]));
	return { record, pipe, version, snapshot, signals };
}
