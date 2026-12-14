/**
 * Validation of a snapshot before resume: its plain shape, then the pipe it was taken from, then its
 * migration to the version of the pipe (migrate.ts, when the pipe has migrations), then the version and the
 * paths. Every failure is an EsteiraError "snapshot-mismatch" with the reason and its own message (what a
 * migration throws rises as it is).
 *
 * Layer: persist
 */

import { EsteiraError, type EsteiraErrorDetails } from "../domain/errors";
import { kindOf } from "../domain/kinds";
import type { CompiledPipe } from "../domain/node";
import { normalizePath } from "../domain/path";
import { SNAPSHOT_FORMAT, type SnapshotData } from "../domain/snapshot";
import { versionOf } from "../domain/version";
import type { TrailEntry } from "../types";
import { persistOf } from "./kinds";
import { migrateSnapshot } from "./migrate";
import { settledPaths } from "./snapshot";

/** Builds the EsteiraError "snapshot-mismatch" that resume throws, with its own message. */
function mismatch(
	details: EsteiraErrorDetails["snapshot-mismatch"],
	message: string,
): EsteiraError<"snapshot-mismatch"> {
	return new EsteiraError("snapshot-mismatch", details, message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function isPlain(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function shape(message: string): EsteiraError<"snapshot-mismatch"> {
	return mismatch({ reason: "shape" }, `esteira: ${message}`);
}

/** True for a path that names a top-level stage (any branch of a parallel group). */
function isStageKey(pipe: CompiledPipe, key: string): boolean {
	return pipe.root.stages.some((stage) =>
		kindOf(stage)
			.entries(stage)
			.some((entry) => entry.path === key),
	);
}

/** The stored outcome of a branch or an item with settle. */
const isOutcome = (value: unknown): boolean =>
	isRecord(value) && typeof value.ok === "boolean";

/** What a map stores: its item count while its items run, the list of results once it ends. */
const isMapValue = (value: unknown): boolean =>
	Array.isArray(value) ||
	(typeof value === "number" && Number.isInteger(value) && value >= 0);

const isTrailEntry = (entry: unknown): entry is TrailEntry =>
	isRecord(entry) &&
	typeof entry.path === "string" &&
	typeof entry.status === "string";

/** A wait of snapshot.suspended: { token, data?, deadline?, until? }. */
const isSuspendedWait = (value: unknown): boolean =>
	isRecord(value) &&
	typeof value.token === "string" &&
	(value.deadline === undefined || typeof value.deadline === "number") &&
	(value.until === undefined || typeof value.until === "number");

/**
 * format and suspended: a snapshot without format is of the first format and has no suspended; one of
 * "esteira-snapshot/2" may have suspended, a plain object of waits.
 */
function isFormatted(snapshot: Record<string, unknown>): boolean {
	if (snapshot.format === undefined) return snapshot.suspended === undefined;
	if (snapshot.format !== SNAPSHOT_FORMAT) return false;
	const suspended = snapshot.suspended;
	return (
		suspended === undefined ||
		(isPlain(suspended) && Object.values(suspended).every(isSuspendedWait))
	);
}

/** Type guard for the plain shape of a snapshot (the pipe is not consulted). */
function isSnapshotData(snapshot: unknown): snapshot is SnapshotData {
	return (
		isRecord(snapshot) &&
		isFormatted(snapshot) &&
		typeof snapshot.pipe === "string" &&
		typeof snapshot.version === "string" &&
		typeof snapshot.runId === "string" &&
		(snapshot.at === null || typeof snapshot.at === "string") &&
		isPlain(snapshot.state) &&
		Array.isArray(snapshot.trail) &&
		snapshot.trail.every(isTrailEntry)
	);
}

/** Reports the first field that breaks the shape, with its own message. */
function shapeError(snapshot: unknown): EsteiraError<"snapshot-mismatch"> {
	if (!isRecord(snapshot)) return shape("a snapshot must be an object");
	for (const key of ["pipe", "version", "runId"] as const) {
		if (typeof snapshot[key] !== "string")
			return shape(`snapshot.${key} must be a string`);
	}
	if (snapshot.at !== null && typeof snapshot.at !== "string")
		return shape("snapshot.at must be a string or null");
	if (!isPlain(snapshot.state))
		return shape("snapshot.state must be a plain object");
	if (snapshot.format !== undefined && snapshot.format !== SNAPSHOT_FORMAT)
		return shape(`snapshot.format must be "${SNAPSHOT_FORMAT}" (or absent)`);
	if (snapshot.format === undefined && snapshot.suspended !== undefined)
		return shape(`snapshot.suspended needs format "${SNAPSHOT_FORMAT}"`);
	if (snapshot.suspended !== undefined && !isFormatted(snapshot))
		return shape(
			"snapshot.suspended must map paths to { token, data?, deadline?, until? }",
		);
	return shape("snapshot.trail must be an array of { path, status }");
}

/** Checks that the snapshot was taken from this pipe. */
function checkPipe(pipe: CompiledPipe, data: SnapshotData): void {
	if (data.pipe !== pipe.name) {
		throw mismatch(
			{ reason: "pipe", expected: pipe.name, actual: data.pipe },
			`esteira: snapshot of pipe "${data.pipe}" cannot resume pipe "${pipe.name}"`,
		);
	}
}

/** Checks that the snapshot is of the version of the pipe, with paths the pipe has. */
function checkAgainstPipe(pipe: CompiledPipe, data: SnapshotData): void {
	const version = versionOf(pipe);
	if (data.version !== version) {
		throw mismatch(
			{ reason: "version", expected: version, actual: data.version },
			`esteira: snapshot version ${data.version} does not match pipe "${pipe.name}" (${version}): its structure changed`,
		);
	}
	const outcomes = settledPaths(pipe);
	for (const [path, value] of Object.entries(data.state)) {
		const template = normalizePath(path);
		const node = pipe.byPath.get(template);
		if (node === undefined || !persistOf(node).stored || path === "") {
			throw mismatch(
				{ reason: "path", path },
				`esteira: snapshot.state has "${path}", which is not a node of pipe "${pipe.name}"`,
			);
		}
		if (outcomes.has(template) && !isOutcome(value))
			throw mismatch(
				{ reason: "shape", path },
				`esteira: snapshot.state "${path}" must be { ok, value } or { ok: false, error } (settle)`,
			);
		if (node.kind === "map" && !isMapValue(value))
			throw mismatch(
				{ reason: "shape", path },
				`esteira: snapshot.state "${path}" must be the item count or the list of results of the map`,
			);
	}
	for (const path of Object.keys(data.suspended ?? {})) {
		if (pipe.byPath.get(normalizePath(path))?.kind !== "wait")
			throw mismatch(
				{ reason: "path", path },
				`esteira: snapshot.suspended has "${path}", which is not a wait of pipe "${pipe.name}"`,
			);
	}
	if (data.at !== null && !isStageKey(pipe, data.at)) {
		throw mismatch(
			{ reason: "path", path: data.at },
			`esteira: snapshot.at "${data.at}" is not a top-level step of pipe "${pipe.name}"`,
		);
	}
}

/**
 * Checks a snapshot against the pipe, migrating it first when the pipe has migrations from its version;
 * throws EsteiraError "snapshot-mismatch" (or what a migration threw), or returns it, migrated, as plain data.
 */
export function validateSnapshot(
	pipe: CompiledPipe,
	snapshot: unknown,
): SnapshotData {
	if (!isSnapshotData(snapshot)) throw shapeError(snapshot);
	checkPipe(pipe, snapshot);
	const data = migrateSnapshot(pipe, snapshot, isSnapshotData);
	checkAgainstPipe(pipe, data);
	return data;
}
