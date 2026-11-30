/**
 * Migration of a snapshot taken by an older version of a pipe (pipe(name, { version, migrate })): while the
 * pipe has a migration from the version of the snapshot, it runs and its result takes the place of the
 * snapshot. Each step names the next version itself, so a step may skip versions. Migrations are plain
 * functions, synchronous (they run inside sync pipes) and expected to be pure: resume may run them again
 * (a durable engine checks a snapshot before it claims a run, and the resume checks it once more).
 * What a migration throws rises as it is; a result that is not a snapshot is "snapshot-mismatch" "shape",
 * one of another pipe is "pipe", and a chain that does not move forward (the same version again) is
 * "version". Layer: persist.
 */
import { EsteiraError } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import type { SnapshotData } from "../domain/snapshot";
import { type Migrations, migrationsOf, versionOf } from "../domain/version";
import { isThenable } from "../exec/util";

/** A guard for the plain shape of a snapshot (validate-snapshot.ts has it). */
export type SnapshotGuard = (value: unknown) => value is SnapshotData;

/**
 * The snapshot migrated to the version of the pipe, as far as its migrations go (the caller then checks the
 * version); the snapshot itself when the pipe has no migration from its version.
 * @throws EsteiraError "snapshot-mismatch" ("shape", "pipe" or "version"), or what a migration threw.
 */
export function migrateSnapshot(
	pipe: CompiledPipe,
	data: SnapshotData,
	isSnapshot: SnapshotGuard,
): SnapshotData {
	const table = migrationsOf(pipe);
	if (table === undefined) return data;
	const target = versionOf(pipe);
	const seen = new Set<string>();
	let current = data;
	while (current.version !== target && Object.hasOwn(table, current.version)) {
		seen.add(current.version);
		current = migrateOnce(pipe, table, current, isSnapshot);
		if (seen.has(current.version))
			throw new EsteiraError(
				"snapshot-mismatch",
				{ reason: "version", expected: target, actual: current.version },
				`esteira: the migrations of pipe "${pipe.name}" do not move version "${current.version}" forward`,
			);
	}
	return current;
}

/** Runs the migration from the version of data and checks what it gives. */
function migrateOnce(
	pipe: CompiledPipe,
	table: Migrations,
	data: SnapshotData,
	isSnapshot: SnapshotGuard,
): SnapshotData {
	const from = data.version;
	const step = table[from];
	const next = step ? step(data) : data;
	const where = `the migration of pipe "${pipe.name}" from version "${from}"`;
	if (isThenable(next))
		throw new EsteiraError(
			"snapshot-mismatch",
			{ reason: "shape" },
			`esteira: ${where} returned a promise; migrations are synchronous`,
		);
	if (!isSnapshot(next))
		throw new EsteiraError(
			"snapshot-mismatch",
			{ reason: "shape" },
			`esteira: ${where} did not return a snapshot`,
		);
	if (next.pipe !== pipe.name)
		throw new EsteiraError(
			"snapshot-mismatch",
			{ reason: "pipe", expected: pipe.name, actual: next.pipe },
			`esteira: ${where} returned a snapshot of pipe "${next.pipe}"`,
		);
	return next;
}
