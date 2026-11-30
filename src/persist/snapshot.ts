/**
 * Snapshots (0.2): the checkpoint hook of a run. After each named step completes, the executor calls the
 * checkpoint, which builds a snapshot (plain data: pipe, version, runId, input, at, state, trail), hands it
 * to options.onSnapshot and returns it, so the executor keeps the last one for failureOf(error).snapshot.
 * The executor serializes the calls and marks what they throw (phase "snapshot").
 *
 * Layer: persist
 */

import { EsteiraError } from "../domain/errors";
import { kindOf } from "../domain/kinds";
import {
	type CompiledNode,
	type CompiledPipe,
	optionsOf,
} from "../domain/node";
import { normalizePath } from "../domain/path";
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
import { persistOf } from "./kinds";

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

const excluded = new WeakMap<CompiledPipe, ReadonlySet<string>>();

/** Paths of the nodes with snapshot: false (templates inside maps). Cached per compiled pipe. */
export function excludedPaths(pipe: CompiledPipe): ReadonlySet<string> {
	let found = excluded.get(pipe);
	if (!found) {
		const paths = new Set<string>();
		for (const [path, node] of pipe.byPath)
			if (optionsOf(node)?.snapshot === false) paths.add(path);
		found = paths;
		excluded.set(pipe, found);
	}
	return found;
}

/** True for a node with snapshot: false and for everything below one (nested steps, cases, map items). */
export function isExcluded(pipe: CompiledPipe, path: string): boolean {
	const paths = excludedPaths(pipe);
	if (paths.size === 0) return false;
	const template = normalizePath(path);
	for (const p of paths)
		if (
			template === p ||
			template.startsWith(`${p}/`) ||
			template.startsWith(`${p}:`)
		)
			return true;
	return false;
}

const settled = new WeakMap<CompiledPipe, ReadonlySet<string>>();

/**
 * Paths whose outcome is stored: the branches of the groups with settle, and the template of the items of a
 * map with settle ("items/~": compare normalizePath(path)). Cached per compiled pipe.
 */
export function settledPaths(pipe: CompiledPipe): ReadonlySet<string> {
	let found = settled.get(pipe);
	if (!found) {
		const paths = new Set<string>();
		for (const node of pipe.byPath.values()) {
			if (node.kind === "parallel" && node.settle)
				for (const branch of node.stages) paths.add(branch.path);
			if (node.kind === "map" && node.settle) paths.add(node.target.path);
		}
		found = paths;
		settled.set(pipe, found);
	}
	return found;
}

/** The plain form of an error in a snapshot: its name and message, so it survives JSON. */
function errorData(error: unknown): { name: string; message: string } {
	const record =
		typeof error === "object" && error !== null
			? (error as { name?: unknown; message?: unknown })
			: {};
	return {
		name: typeof record.name === "string" ? record.name : "Error",
		message:
			typeof record.message === "string" ? record.message : String(error),
	};
}

/**
 * The stored form of an outcome: { ok: true, value } with the value encoded, or { ok: false, error } with the
 * error reduced to { name, message }.
 */
function encodeOutcome(
	outcome: unknown,
	encode: ((value: unknown) => unknown) | undefined,
): unknown {
	const { ok, value, error } = outcome as {
		ok?: unknown;
		value?: unknown;
		error?: unknown;
	};
	if (ok !== true) return { ok: false, error: errorData(error) };
	return { ok: true, value: encode ? encode(value) : value };
}

const DONE = new Set(["ok", "skipped", "restored"]);

/** True when outputs holds the output of the node: present, and not a partial value (a map's item count). */
function completed(
	outputs: ReadonlyMap<string, unknown>,
	node: CompiledNode,
): boolean {
	if (!outputs.has(node.path)) return false;
	const partial = persistOf(node).partial;
	return partial === undefined || !partial(outputs.get(node.path));
}

/**
 * The top-level stage to resume from: the first one not completed (for a parallel group, its first branch),
 * or null when every stage completed.
 */
export function atOf(
	pipe: CompiledPipe,
	outputs: ReadonlyMap<string, unknown>,
): string | null {
	for (const stage of pipe.root.stages) {
		const entries = kindOf(stage).entries(stage);
		const [first] = entries;
		if (
			first !== undefined &&
			!entries.every((entry) => completed(outputs, entry))
		)
			return first.name;
	}
	return null;
}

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
	const outputs = point.outputs;
	const state: Record<string, unknown> = {};
	const outcomes = settledPaths(pipe);
	for (const [path, raw] of outputs) {
		const template = normalizePath(path);
		const node = pipe.byPath.get(template);
		// Keys runFrom was given that are not nodes of the pipe stay out.
		if (node === undefined || isExcluded(pipe, path)) continue;
		const own = optionsOf(node)?.encode;
		const encode = outcomes.has(template)
			? (value: unknown) => encodeOutcome(value, own)
			: own;
		let encoded = raw;
		if (encode) {
			const cached = cache.get(path);
			if (cached !== undefined && cached.raw === raw) encoded = cached.encoded;
			else {
				encoded = encode(raw);
				cache.set(path, { raw, encoded });
			}
		}
		if (encoded !== undefined) state[path] = encoded;
	}
	for (const path of cache.keys()) if (!outputs.has(path)) cache.delete(path);
	const trail: TrailEntry[] = [];
	for (const entry of point.trail)
		if (!DONE.has(entry.status) || outputs.has(entry.path))
			trail.push({ ...entry });
	const snapshot: SnapshotData = {
		format: SNAPSHOT_FORMAT,
		pipe: pipe.name,
		version,
		runId: point.runId,
		input: point.input,
		at: atOf(pipe, outputs),
		state: Object.freeze(state),
		trail: Object.freeze(trail),
	};
	return Object.freeze(
		point.suspended
			? { ...snapshot, suspended: suspendedOf(point.suspended) }
			: snapshot,
	);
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
	return (point) => {
		// After a failed onSnapshot the run is stopping; a sibling branch still queued gets the last snapshot.
		if (failed) return last;
		const snapshot = buildSnapshot(pipe, point, cache, version);
		let result: unknown;
		try {
			result = onSnapshot(snapshot);
		} catch (error) {
			failed = true;
			throw error;
		}
		if (!isThenable(result)) {
			last = snapshot;
			return snapshot;
		}
		if (sync) {
			failed = true;
			Promise.resolve(result).then(undefined, () => {});
			throw new EsteiraError("sync-violation", {
				path: point.completed,
				reason: "promise",
			});
		}
		return Promise.resolve(result).then(
			() => {
				last = snapshot;
				return snapshot;
			},
			(error) => {
				failed = true;
				throw error;
			},
		);
	};
}
