/**
 * The versions of the pipes of an engine: for each name, the current pipe (what start, describe and spec use)
 * and every version the engine still runs, by version. A stored run goes on with the pipe of its own version
 * when the engine still has it (so runs of an old deploy drain on the old code), else with the current pipe,
 * whose migrations (pipe(name, { migrate })) carry its snapshot forward; a snapshot neither can resume is
 * refused before the run is claimed. When a migration ran, the claim writes the migrated snapshot along with
 * the new version (claimOf). Layer: durable.
 */
import { compiledOf } from "../declare/pipe";
import type { SnapshotData, WaitInfo } from "../domain/snapshot";
import { versionOf } from "../domain/version";
import { validateMarked } from "../persist/resume";
import type { AnyPipe } from "../types";
import type { RunRecord } from "./ports";
import type { RecordChange } from "./record";
import type { DurablePipe } from "./turn";

/** A pipe of the engine, or the versions of a pipe with the current one first. */
export type PipeVersions = AnyPipe | readonly [AnyPipe, ...AnyPipe[]];

/** The versions of one pipe of the engine. */
export interface Versions {
	/** The first pipe given: new runs start with it. */
	readonly current: AnyPipe;
	/** The version of current. */
	readonly version: string;
	/** Every pipe given, by its version. */
	readonly byVersion: ReadonlyMap<string, AnyPipe>;
}

/** The versions of the pipes of an engine, by the name commands use. */
export type PipeTable = ReadonlyMap<string, Versions>;

const isList = (
	entry: PipeVersions,
): entry is readonly [AnyPipe, ...AnyPipe[]] => Array.isArray(entry);

function versionsOf(name: string, entry: PipeVersions): Versions {
	const list: readonly AnyPipe[] = isList(entry) ? entry : [entry];
	const [current] = list;
	if (!current)
		throw new TypeError(`esteira: the engine pipe "${name}" has no version`);
	const byVersion = new Map<string, AnyPipe>();
	for (const pipe of list) {
		const version = versionOf(compiledOf(pipe));
		if (pipe.name !== current.name)
			throw new TypeError(
				`esteira: the versions of the engine pipe "${name}" must be of one pipe, not "${current.name}" and "${pipe.name}"`,
			);
		if (byVersion.has(version))
			throw new TypeError(
				`esteira: the engine pipe "${name}" has version "${version}" twice`,
			);
		byVersion.set(version, pipe);
	}
	return { current, version: versionOf(compiledOf(current)), byVersion };
}

/**
 * The table of the pipes given to createEngine.
 * @throws TypeError when a pipe is not a pipe of esteira, a list of versions is empty, mixes pipes of
 * different names or has a version twice.
 */
export function pipeTable(
	pipes: Readonly<Record<string, PipeVersions>>,
): PipeTable {
	const table = new Map<string, Versions>();
	for (const [name, entry] of Object.entries(pipes))
		table.set(name, versionsOf(name, entry));
	return table;
}

/** The versions of the pipe with this name. @throws TypeError when the engine has none. */
export function versionsNamed(table: PipeTable, name: string): Versions {
	const versions = table.get(name);
	if (!versions)
		throw new TypeError(`esteira: the engine has no pipe "${name}"`);
	return versions;
}

/**
 * The pipe a stored run goes on with: the one of the version of its snapshot (of the record, without a
 * snapshot) when the engine has it, else the current one. @throws TypeError when the engine has no such pipe.
 */
export function pipeFor(
	table: PipeTable,
	record: RunRecord,
): { pipe: AnyPipe; version: string } {
	const versions = versionsNamed(table, record.pipe);
	const stored = record.snapshot?.version ?? record.version;
	const exact = versions.byVersion.get(stored);
	return exact
		? { pipe: exact, version: stored }
		: { pipe: versions.current, version: versions.version };
}

/** A stored run, ready to go on: its pipe, the version of that pipe and its snapshot checked against it. */
export interface ResolvedRun {
	readonly pipe: DurablePipe;
	readonly version: string;
	/** The snapshot of the record, validated (migrated when the pipe has migrations from its version). */
	readonly snapshot?: SnapshotData;
}

/**
 * The pipe a stored run goes on with (pipeFor) and its snapshot checked against it, writing nothing.
 * @throws EsteiraError "snapshot-mismatch" (failureOf phase "snapshot") when that pipe cannot resume the
 * snapshot, or what a migration threw; TypeError when the engine has no such pipe.
 */
export function resolveRun(table: PipeTable, record: RunRecord): ResolvedRun {
	const { pipe, version } = pipeFor(table, record);
	if (!record.snapshot) return { pipe, version };
	return {
		pipe,
		version,
		snapshot: validateMarked(compiledOf(pipe), record.snapshot),
	};
}

/** The waits of a snapshot as a RunRecord keeps them. */
function waitsOf(snapshot: SnapshotData): WaitInfo[] {
	return Object.entries(snapshot.suspended ?? {}).map(([path, wait]) => ({
		path,
		...wait,
	}));
}

/**
 * What the claim of a resolved run writes besides its status: the version that goes on with it and, when a
 * migration moved its snapshot, the migrated snapshot (and the waits of a record that has any, from it), so
 * the record never holds a new version with a snapshot of the old one, and the turn starts from (and
 * compensates) the migrated snapshot without migrating it again.
 */
export function claimOf(record: RunRecord, run: ResolvedRun): RecordChange {
	const { snapshot, version } = run;
	if (!snapshot || snapshot.version === record.snapshot?.version)
		return { version };
	return record.waits.length > 0
		? { version, snapshot, waits: waitsOf(snapshot) }
		: { version, snapshot };
}
