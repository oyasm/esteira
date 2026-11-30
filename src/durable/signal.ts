/**
 * What engine.signal does before it claims a run: finds the run and the wait a signal targets, and admits
 * the payload through the validate of that wait, so that a refused signal rejects with the error of validate
 * and writes nothing (the run stays suspended, at the same revision). Layer: durable.
 */
import { compiledOf } from "../declare/pipe";
import { EsteiraError } from "../domain/errors";
import { admitAhead } from "../persist/signals";
import type { SnapshotData } from "../domain/snapshot";
import type { AnyPipe } from "../types";
import { pipeNamed } from "./handle";
import type { RunRecord, RunStore } from "./ports";
import type { SignalTarget } from "./protocol";

/** A suspended run a signal targets, and what to resume it with. */
export interface SignalTurn {
	readonly record: RunRecord;
	/** The snapshot the run is suspended with. */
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
 * Reads the run a signal targets, checks it waits there and admits the payload, writing nothing.
 * @throws EsteiraError "conflict" (no such run or token, or the run is not suspended), "snapshot-mismatch"
 * with reason "signal" (the run does not wait at that path or token), or what the validate of the wait threw
 * (failureOf phase "signal").
 */
export async function admitSignal(
	store: RunStore,
	pipes: Readonly<Record<string, AnyPipe>>,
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
	const signals = { [key]: payload };
	const pipe = compiledOf(pipeNamed(pipes, record.pipe));
	await admitAhead(pipe, signals, new Map([[wait.path, payload]]));
	return { record, snapshot: record.snapshot, signals };
}
