/**
 * What building a snapshot of a pipe needs, decided once per compiled pipe: the paths left out (snapshot:
 * false), the paths whose outcome is stored (settle), the encoder of each node path and the entries of
 * each top-level stage. A snapshot is built after every completed node, so nothing here is worked out again
 * per snapshot or per output. Layer: persist.
 */
import { kindOf } from "../domain/kinds";
import { type CompiledPipe, optionsOf } from "../domain/node";
import { normalizePath } from "../domain/path";
import { persistOf } from "./kinds";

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
 * Paths whose outcome is stored: the nodes with settle, the branches of the groups with settle, and the template of the items of a
 * map with settle ("items/~": compare normalizePath(path)). Cached per compiled pipe.
 */
export function settledPaths(pipe: CompiledPipe): ReadonlySet<string> {
	let found = settled.get(pipe);
	if (!found) {
		const paths = new Set<string>();
		for (const node of pipe.byPath.values()) {
			const marks = kindOf(node).structure(node);
			if (marks.outcome) paths.add(node.path);
			if (marks.settle)
				for (const child of kindOf(node).children(node)) paths.add(child.path);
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

/** How the output at a node path is stored: through encode (with the outcome wrapper of settle), or as is. */
export interface Encoder {
	readonly encode: ((value: unknown) => unknown) | undefined;
}

/** A top-level stage as atOf reads it: the name to resume from and the entries that must be completed. */
interface StagePlan {
	readonly name: string;
	readonly entries: readonly {
		readonly path: string;
		readonly partial: ((value: unknown) => boolean) | undefined;
	}[];
}

/** The snapshot plan of one compiled pipe. */
export interface SnapshotPlan {
	/** By template path; a path that is not a node, or is left out, has no encoder. */
	readonly encoders: ReadonlyMap<string, Encoder>;
	readonly stages: readonly StagePlan[];
}

const plans = new WeakMap<CompiledPipe, SnapshotPlan>();

/** The snapshot plan of a pipe, built on first use and cached. */
export function snapshotPlan(pipe: CompiledPipe): SnapshotPlan {
	let found = plans.get(pipe);
	if (!found) {
		found = { encoders: encodersOf(pipe), stages: stagesOf(pipe) };
		plans.set(pipe, found);
	}
	return found;
}

function encodersOf(pipe: CompiledPipe): ReadonlyMap<string, Encoder> {
	const outcomes = settledPaths(pipe);
	const encoders = new Map<string, Encoder>();
	for (const [template, node] of pipe.byPath) {
		if (isExcluded(pipe, template)) continue;
		const own = optionsOf(node)?.encode;
		encoders.set(template, {
			encode: outcomes.has(template)
				? (value: unknown) => encodeOutcome(value, own)
				: own,
		});
	}
	return encoders;
}

function stagesOf(pipe: CompiledPipe): StagePlan[] {
	const stages: StagePlan[] = [];
	for (const stage of pipe.root.stages) {
		const entries = kindOf(stage).entries(stage);
		const [first] = entries;
		if (first === undefined) continue;
		stages.push({
			name: first.name,
			entries: entries.map((entry) => ({
				path: entry.path,
				partial: persistOf(entry).partial,
			})),
		});
	}
	return stages;
}

/** The encoder of the output at path (a run path: item segments are normalized), if it is stored. */
export function encoderAt(
	plan: SnapshotPlan,
	path: string,
): Encoder | undefined {
	return plan.encoders.get(normalizePath(path));
}

/**
 * The top-level stage to resume from: the first one not completed (for a parallel group, its first branch),
 * or null when every stage completed. Completed: present in outputs, and not a partial value (a map's item
 * count).
 */
export function atOf(
	plan: SnapshotPlan,
	outputs: ReadonlyMap<string, unknown>,
): string | null {
	for (const stage of plan.stages)
		for (const { path, partial } of stage.entries)
			if (!outputs.has(path) || partial?.(outputs.get(path)) === true)
				return stage.name;
	return null;
}
