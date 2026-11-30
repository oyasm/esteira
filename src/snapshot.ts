/**
 * Snapshots (0.2): the checkpoint hook of a run. After each named step completes, the executor calls the
 * checkpoint, which builds a snapshot (plain data: pipe, version, runId, input, at, state, trail), hands it
 * to options.onSnapshot and returns it, so the executor keeps the last one for failureOf(error).snapshot.
 * The executor serializes the calls and marks what they throw (phase "snapshot"). Installs
 * runtime.createCheckpoint when imported.
 */
import { type CompiledPipe, optionsOf } from "./domain/node";
import { versionOf } from "./domain/version";
import { SyncViolation } from "./errors";
import { type AnyRunOptions, type Checkpoint, install } from "./runtime";
import type { SnapshotData, TrailEntry } from "./types";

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

/** Paths of the nodes with snapshot: false. Cached per compiled pipe. */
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

/** True for a node with snapshot: false and for everything below one (nested steps and cases). */
export function isExcluded(pipe: CompiledPipe, path: string): boolean {
	const paths = excludedPaths(pipe);
	if (paths.size === 0) return false;
	for (const p of paths)
		if (path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}:`))
			return true;
	return false;
}

const DONE = new Set(["ok", "skipped", "restored"]);

/**
 * The top-level stage to resume from: the first one not completed (for a parallel group, its first branch),
 * or null when every stage completed.
 */
export function atOf(
	pipe: CompiledPipe,
	outputs: ReadonlyMap<string, unknown>,
): string | null {
	for (const stage of pipe.root.stages ?? []) {
		if (stage.kind === "parallel") {
			const [first] = stage.stages;
			if (
				first !== undefined &&
				!stage.stages.every((branch) => outputs.has(branch.path))
			)
				return first.name;
		} else if (!outputs.has(stage.path)) return stage.name;
	}
	return null;
}

/**
 * Builds one snapshot from a checkpoint point. state: the output of every node in point.outputs, by path,
 * encoded with the encode of its step, except nodes with snapshot: false (and what is below them) and
 * outputs whose encoded value is undefined (so a snapshot equals itself after JSON.stringify/parse).
 * trail: point.trail without the ok/skipped/restored entries of nodes not in outputs (unchosen cases,
 * outputs discarded by a retry of their parent). Throws what encode throws.
 */
export function buildSnapshot(
	pipe: CompiledPipe,
	point: Checkpoint,
	cache: EncodeCache,
	version: string = versionOf(pipe),
): SnapshotData {
	const outputs = point.outputs;
	const state: Record<string, unknown> = {};
	for (const [path, raw] of outputs) {
		const node = pipe.byPath.get(path);
		// Keys runFrom was given that are not nodes of the pipe stay out.
		if (node === undefined || isExcluded(pipe, path)) continue;
		const encode = optionsOf(node)?.encode;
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
	return Object.freeze({
		pipe: pipe.name,
		version,
		runId: point.runId,
		input: point.input,
		at: atOf(pipe, outputs),
		state: Object.freeze(state),
		trail: Object.freeze(trail),
	});
}

/**
 * The checkpoint hook of one run, or undefined without options.onSnapshot (then no snapshot is built, and
 * failureOf(error).snapshot is absent). Snapshots hold plain values even when capture is off: capture governs
 * events only. Use encode on a step to mask or drop fields, or snapshot: false to leave it out.
 * In a sync pipe, onSnapshot must be synchronous: a returned thenable throws SyncViolation.
 */
export function createCheckpoint(
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
	seed?: Seed,
): Checkpointer | undefined {
	const onSnapshot = options?.onSnapshot as
		| ((snapshot: SnapshotData) => unknown)
		| undefined;
	if (typeof onSnapshot !== "function") return undefined;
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
		const thenable =
			((typeof result === "object" && result !== null) ||
				typeof result === "function") &&
			typeof (result as { then?: unknown }).then === "function";
		if (!thenable) {
			last = snapshot;
			return snapshot;
		}
		if (sync) {
			failed = true;
			Promise.resolve(result).then(undefined, () => {});
			throw new SyncViolation(point.completed, "promise");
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

install({ createCheckpoint });
