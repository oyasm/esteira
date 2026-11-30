/**
 * Plain data out of a run, for the ports: errors as ErrorInfo, events as RunEvent, and the next revision of a
 * RunRecord. Pure. Layer: durable.
 */
import { EsteiraError, failureOf } from "../domain/errors";
import type { PipeEvent } from "../types";
import type { ErrorInfo, RunEvent, RunRecord } from "./ports";

/** An error as plain data: name, message and the code of an EsteiraError (or a string code of another error). */
export function errorInfo(error: unknown): ErrorInfo {
	if (!(error instanceof Error))
		return { name: "Error", message: String(error) };
	const info: ErrorInfo = { name: error.name, message: error.message };
	const code: unknown = Reflect.get(error, "code");
	if (typeof code === "string") info.code = code;
	return info;
}

/**
 * The details of an EsteiraError, which are plain data, for a reply; for any other error that refused a signal
 * (failureOf phase "signal"), { phase: "signal", path } with the path of the wait; for any other error that
 * refused a snapshot (failureOf phase "snapshot", such as what a migration threw), { phase: "snapshot", path? }
 * with the path when it has one; else undefined.
 */
export function detailsOf(error: unknown): unknown {
	if (error instanceof EsteiraError) return error.details;
	const failure = failureOf(error);
	switch (failure?.phase) {
		case "signal":
			return { phase: "signal", path: failure.path };
		case "snapshot":
			return failure.path === ""
				? { phase: "snapshot" }
				: { phase: "snapshot", path: failure.path };
		default:
			return undefined;
	}
}

/** A PipeEvent as the EventStore keeps it: its error as ErrorInfo, without the description of run:start. */
export function toRunEvent(event: PipeEvent): RunEvent {
	switch (event.type) {
		case "run:start": {
			const { description, ...rest } = event;
			return rest;
		}
		case "node:start":
		case "node:items":
		case "node:choice":
			return event;
		default: {
			const { error, ...rest } = event;
			return error === undefined ? rest : { ...rest, error: errorInfo(error) };
		}
	}
}

/** Fields of a record that a write may set or clear (undefined clears). */
export type RecordChange = Partial<
	Pick<
		RunRecord,
		"status" | "version" | "snapshot" | "waits" | "error" | "output"
	>
>;

/** The next revision of record: change applied, keys set to undefined removed, revision and updatedAt moved. */
export function nextRevision(
	record: RunRecord,
	change: RecordChange,
	now: number,
): RunRecord {
	const next: RunRecord = {
		...record,
		...change,
		revision: record.revision + 1,
		updatedAt: now,
	};
	for (const key of ["snapshot", "error", "output"] as const)
		if (next[key] === undefined) delete next[key];
	return next;
}
