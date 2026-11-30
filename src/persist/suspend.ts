/**
 * The snapshot of a suspended run: built from the outputs and the trail when the run stops at its waits, with
 * the waits in snapshot.suspended, and handed to onSnapshot like the others.
 *
 * Layer: persist
 */
import { EsteiraError } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import type { SnapshotData } from "../domain/snapshot";
import type { AnyRunOptions, SuspendPoint } from "../exec/hooks";
import { analyze } from "../exec/state";
import { isThenable } from "../exec/util";
import { buildSnapshot, onSnapshotOf, type Seed } from "./snapshot";

/** What createSuspend gives: the snapshot of a suspended run, after onSnapshot accepted it. */
export type Suspender = (
	point: SuspendPoint,
) => SnapshotData | Promise<SnapshotData>;

/**
 * The hook that builds the snapshot of a suspended run (with snapshot.suspended) and hands it to
 * options.onSnapshot, when given: undefined for a pipe that has no wait. The snapshot is built even without
 * onSnapshot: it is what EsteiraError "suspended" and start() carry. In a sync pipe a thenable from onSnapshot
 * throws EsteiraError "sync-violation"; an error of onSnapshot is the error of the run.
 */
export function createSuspend(
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
	seed?: Seed,
): Suspender | undefined {
	if (!analyze(pipe).waits) return undefined;
	const onSnapshot = onSnapshotOf(options);
	return (point) => {
		const snapshot = buildSnapshot(pipe, point, new Map(seed));
		const result = onSnapshot?.(snapshot);
		if (!isThenable(result)) return snapshot;
		if (pipe.mode === "sync") {
			Promise.resolve(result).then(undefined, () => {});
			throw new EsteiraError("sync-violation", {
				path: [...point.suspended.keys()][0] ?? "",
				reason: "promise",
			});
		}
		return Promise.resolve(result).then(() => snapshot);
	};
}
