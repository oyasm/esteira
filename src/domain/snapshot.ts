/**
 * The plain form of a snapshot and of the waits a suspended run hands back. Types and one constant, so
 * that the errors (EsteiraError "suspended") and every layer above can name them. Layer: domain.
 */
import type { TrailEntry } from "./context";

/**
 * The format of the snapshots written now. Snapshots without a format are of the first format (before 0.5):
 * resume still reads them. Not to be confused with VERSION_FORMAT (version.ts), which is hashed into the
 * version of a pipe and does not change with the shape of the snapshot.
 */
export const SNAPSHOT_FORMAT = "esteira-snapshot/2";

/** A wait without its signal, as a snapshot keeps it under its path (snapshot.suspended). */
export interface SuspendedWait {
	/** Random id of the wait; resume accepts a signal by token or by path. */
	readonly token: string;
	/** What the data of the wait gave, when it has data. */
	readonly data?: unknown;
	/** When the host should act, in ms of the run clock (the time of the suspension plus the declared deadline). */
	readonly deadline?: number;
	/**
	 * A sleep: the time it wakes up, in ms of the run clock. A resume from then on completes it without a
	 * signal; before, it suspends again with the same token. A signal wakes it early.
	 */
	readonly until?: number;
}

/** A wait a suspended run is waiting on (EsteiraError "suspended", RunOutcome "suspended"). */
export interface WaitInfo extends SuspendedWait {
	/** Full path of the wait node ("approval", "orders/~2/approve"). */
	readonly path: string;
}

/** The runtime form of every Snapshot<P>: plain data. */
export interface SnapshotData {
	/** "esteira-snapshot/2"; absent in snapshots taken before 0.5. */
	readonly format?: typeof SNAPSHOT_FORMAT;
	readonly pipe: string;
	readonly version: string;
	readonly runId: string;
	readonly input: unknown;
	readonly at: string | null;
	readonly state: { readonly [path: string]: unknown };
	readonly trail: readonly TrailEntry[];
	/** The waits the run stopped at, by path: only in the snapshot of a suspended run. */
	readonly suspended?: { readonly [path: string]: SuspendedWait };
}
