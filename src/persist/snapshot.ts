/**
 * Snapshots (0.2): the checkpoint hook of a run. After each named step completes, the executor calls the
 * checkpoint, which builds a snapshot (plain data: pipe, version, runId, input, at, state, trail), hands it
 * to options.onSnapshot and returns it, so the executor keeps the last one for failureOf(error).snapshot.
 * The executor serializes the calls and marks what they throw (phase "snapshot").
 *
 * Layer: persist
 */

import { EsteiraError } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import {
	SNAPSHOT_FORMAT,
	type SnapshotData,
	type SuspendedWait,
} from "../domain/snapshot";
import { versionOf } from "../domain/version";
import type { AnyRunOptions, Checkpoint } from "../exec/hooks";
import { analyze } from "../exec/state";
import { isThenable } from "../exec/util";
import type { TrailEntry } from "../types";
import { atOf, encoderAt, type SnapshotPlan, snapshotPlan } from "./snapshot-plan";

export { excludedPaths, isExcluded, settledPaths } from "./snapshot-plan";

/** What resume hands to the next run: restored values with their encoded form, so they are not encoded again. */
export type Seed = ReadonlyMap<
	string,
	{ readonly raw: unknown; readonly encoded: unknown }
>;

/** Encoded outputs by path, reused while the raw output stays the same object. */
export type EncodeCache = Map<string, { raw: unknown; encoded: unknown }>;

/** The checkpoint hook of one run: returns the snapshot it built (or a promise of it, while onSnapshot runs). */
export type Checkpointer = (
	point: Checkpoint,
) => SnapshotData | undefined | Promise<SnapshotData>;

const DONE = new Set(["ok", "skipped", "restored"]);

/** What a snapshot is built from: a checkpoint point, or the end of a suspended run (with its waits). */
type SnapshotPoint = Pick<
	Checkpoint,
	"runId" | "input" | "outputs" | "trail"
> & {
	readonly suspended?: ReadonlyMap<string, SuspendedWait>;
};

/** snapshot.suspended: the waits by path, as plain records. */
function suspendedOf(
	waits: ReadonlyMap<string, SuspendedWait>,
): Record<string, SuspendedWait> {
	const out: Record<string, SuspendedWait> = {};
	for (const [path, wait] of waits) out[path] = Object.freeze({ ...wait });
	return Object.freeze(out);
}

/**
 * Builds one snapshot from a checkpoint point (or the end of a suspended run, whose waits go in suspended). state: the output of every node in point.outputs, by path,
 * encoded with the encode of its step, except nodes with snapshot: false (and what is below them) and
 * outputs whose encoded value is undefined (so a snapshot equals itself after JSON.stringify/parse).
 * trail: point.trail without the ok/skipped/restored entries of nodes not in outputs (unchosen cases,
 * outputs discarded by a retry of their parent). Throws what encode throws.
 */
export function buildSnapshot(
	pipe: CompiledPipe,
	point: SnapshotPoint,
	cache: EncodeCache,
	version: string = versionOf(pipe),
): SnapshotData {
	const plan = snapshotPlan(pipe);
	const snapshot: SnapshotData = {
		format: SNAPSHOT_FORMAT,
		pipe: pipe.name,
		version,
		runId: point.runId,
		input: point.input,
		at: atOf(plan, point.outputs),
		state: encodeState(plan, point.outputs, cache),
		trail: trailOf(point),
	};
	return Object.freeze(
		point.suspended
			? { ...snapshot, suspended: suspendedOf(point.suspended) }
			: snapshot,
	);
}

/** The encoded form of one output, reusing the cached one while the raw output is the same object. */
function encodeCached(
	path: string,
	raw: unknown,
	encode: (value: unknown) => unknown,
	cache: EncodeCache,
): unknown {
	const cached = cache.get(path);
	if (cached !== undefined && cached.raw === raw) return cached.encoded;
	const encoded = encode(raw);
	cache.set(path, { raw, encoded });
	return encoded;
}

/** snapshot.state: the encoded output of every node in outputs that has an encoder, by path. */
function encodeState(
	plan: SnapshotPlan,
	outputs: ReadonlyMap<string, unknown>,
	cache: EncodeCache,
): Readonly<Record<string, unknown>> {
	const state: Record<string, unknown> = {};
	for (const [path, raw] of outputs) {
		// Keys runFrom was given that are not nodes of the pipe, and nodes left out, have no encoder.
		const encoder = encoderAt(plan, path);
		if (encoder === undefined) continue;
		const encoded = encoder.encode
			? encodeCached(path, raw, encoder.encode, cache)
			: raw;
		if (encoded !== undefined) state[path] = encoded;
	}
	for (const path of cache.keys()) if (!outputs.has(path)) cache.delete(path);
	return Object.freeze(state);
}

/** snapshot.trail: the trail without the done entries of nodes that are not in outputs. */
function trailOf(point: SnapshotPoint): readonly TrailEntry[] {
	const trail: TrailEntry[] = [];
	for (const entry of point.trail)
		if (!DONE.has(entry.status) || point.outputs.has(entry.path))
			trail.push({ ...entry });
	return Object.freeze(trail);
}

/** The checkpoint of a pipe that has a wait and no onSnapshot: the outputs are recorded, no snapshot is built. */
const recordOnly: Checkpointer = () => undefined;

/** options.onSnapshot, when it is a function. */
export function onSnapshotOf(
	options: AnyRunOptions | undefined,
): ((snapshot: SnapshotData) => unknown) | undefined {
	const onSnapshot = options?.onSnapshot as
		| ((snapshot: SnapshotData) => unknown)
		| undefined;
	return typeof onSnapshot === "function" ? onSnapshot : undefined;
}

/**
 * The checkpoint hook of one run, or undefined without options.onSnapshot (then no snapshot is built, and
 * failureOf(error).snapshot is absent). A pipe that has a wait gets one anyway, which only lets the executor
 * record the outputs, so that a suspension can build its snapshot. Snapshots hold plain values even when capture is off: capture governs
 * events only. Use encode on a step to mask or drop fields, or snapshot: false to leave it out.
 * In a sync pipe, onSnapshot must be synchronous: a returned thenable throws EsteiraError "sync-violation".
 */
export function createCheckpoint(
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
	seed?: Seed,
): Checkpointer | undefined {
	const onSnapshot = onSnapshotOf(options);
	if (!onSnapshot) return analyze(pipe).waits ? recordOnly : undefined;
	const version = versionOf(pipe);
	const cache: EncodeCache = new Map(seed);
	const sync = pipe.mode === "sync";
	let last: SnapshotData | undefined;
	let failed = false;
	const fail = (error: unknown): never => {
		failed = true;
		throw error;
	};
	const remember = (snapshot: SnapshotData) => {
		last = snapshot;
		return snapshot;
	};
	return (point) => {
		// After a failed onSnapshot the run is stopping; a sibling branch still queued gets the last snapshot.
		if (failed) return last;
		const snapshot = buildSnapshot(pipe, point, cache, version);
		let result: unknown;
		try {
			result = onSnapshot(snapshot);
		} catch (error) {
			return fail(error);
		}
		if (!isThenable(result)) return remember(snapshot);
		if (sync) return fail(syncViolation(result, point.completed));
		return Promise.resolve(result).then(() => remember(snapshot), fail);
	};
}

/** The error of an onSnapshot that returned a promise in a sync pipe; the promise is left to settle quietly. */
function syncViolation(result: unknown, path: string): EsteiraError {
	Promise.resolve(result).then(undefined, () => {});
	return new EsteiraError("sync-violation", { path, reason: "promise" });
}
