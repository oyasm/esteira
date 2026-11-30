/**
 * The restore plan of resume: which paths are done, their decoded values, and the choices kept for the nodes
 * in progress (the case of a strategy, the target of a when), as PERSIST_KINDS describes each kind.
 *
 * Layer: persist
 */

import { markFailure } from "../domain/errors";
import {
	type CompiledNode,
	type CompiledPipe,
	optionsOf,
} from "../domain/node";
import { ancestorPaths, ITEM, isWithin, normalizePath } from "../domain/path";
import type { SnapshotData } from "../types";
import { persistOf } from "./kinds";
import { isExcluded, type Seed, settledPaths } from "./snapshot";

/** What resume gives the executor. */
export interface RestorePlan {
	/** Decoded values; presence (not value) marks a node as done. */
	readonly restored: ReadonlyMap<string, unknown>;
	/** Strategy path -> case name; when path -> "then". */
	readonly choices: ReadonlyMap<string, string>;
	/** Map path -> item count, for the maps the snapshot stopped in. */
	readonly counts: ReadonlyMap<string, number>;
	/** For createCheckpoint, so restored values are not encoded again. */
	readonly seed: Seed;
}

const DONE = new Set(["ok", "skipped", "restored"]);

/**
 * Paths done in the snapshot: in state, or with a last trail entry ok, skipped or restored. A path whose last
 * entry is "undone" was compensated (its effect was undone): neither it, nor what lies within it, nor what it
 * lies within is done, so it runs again on resume, inside the nodes around it.
 */
function donePaths(snapshot: SnapshotData): Set<string> {
	const lastStatus = new Map<string, string>();
	for (const entry of snapshot.trail) lastStatus.set(entry.path, entry.status);
	const done = new Set<string>(Object.keys(snapshot.state));
	for (const [path, status] of lastStatus) if (DONE.has(status)) done.add(path);
	for (const [path, status] of lastStatus)
		if (status === "undone") forgetAround(done, path);
	return done;
}

/** Drops from done the path, every path within it and every path it lies within. */
function forgetAround(done: Set<string>, path: string): void {
	for (const at of [...done])
		if (isWithin(at, path) || isWithin(path, at)) done.delete(at);
}

/**
 * The decoded outcome of a branch with settle: { ok: true, value } with the value decoded, or the stored
 * { ok: false, error } as it is (the error stays { name, message }).
 */
function decodeOutcome(
	decode: ((data: unknown) => unknown) | undefined,
	encoded: unknown,
): unknown {
	const outcome = encoded as { ok?: unknown; value?: unknown };
	if (outcome.ok !== true || !decode) return encoded;
	return { ok: true, value: decode(outcome.value) };
}

/** Decodes one stored value; what decode throws is marked phase "snapshot". */
export function decodeValue(
	pipe: CompiledPipe,
	node: CompiledNode,
	path: string,
	encoded: unknown,
): unknown {
	const decode = optionsOf(node)?.decode;
	const outcome = settledPaths(pipe).has(normalizePath(path));
	if (!decode && !outcome) return encoded;
	try {
		return outcome ? decodeOutcome(decode, encoded) : decode?.(encoded);
	} catch (error) {
		markFailure(error, {
			pipe: pipe.name,
			path,
			attempt: 0,
			phase: "snapshot",
		});
		throw error;
	}
}

/** The compiled node at a path of a run: the template of a map item path ("items/~3/x" -> "items/~/x"). */
const nodeAt = (pipe: CompiledPipe, path: string): CompiledNode | undefined =>
	pipe.byPath.get(normalizePath(path));

/**
 * Decodes every done path; drops from done the ones that are not nodes to restore (mutates done). A map
 * whose stored value is its item count is not done: its count goes to counts.
 */
function restoreValues(
	pipe: CompiledPipe,
	snapshot: SnapshotData,
	done: Set<string>,
): {
	restored: Map<string, unknown>;
	seed: Map<string, { raw: unknown; encoded: unknown }>;
	counts: Map<string, number>;
} {
	const restored = new Map<string, unknown>();
	const seed = new Map<string, { raw: unknown; encoded: unknown }>();
	const counts = new Map<string, number>();
	for (const path of [...done]) {
		const node = nodeAt(pipe, path);
		const stored = Object.hasOwn(snapshot.state, path);
		if (
			node === undefined ||
			path === "" ||
			!persistOf(node).stored ||
			isExcluded(pipe, path)
		) {
			done.delete(path);
		} else if (stored && persistOf(node).partial?.(snapshot.state[path])) {
			done.delete(path);
			counts.set(path, Number(snapshot.state[path]));
		} else if (!stored) {
			restored.set(path, undefined);
		} else {
			const encoded = snapshot.state[path];
			const value = decodeValue(pipe, node, path, encoded);
			restored.set(path, value);
			seed.set(path, { raw: value, encoded });
		}
	}
	return { restored, seed, counts };
}

/**
 * The nodes that may keep a choice, at their path in the run: every compiled node outside map items, and,
 * inside them, the item paths that have something done below.
 */
function candidates(
	pipe: CompiledPipe,
	done: ReadonlySet<string>,
): Map<string, CompiledNode> {
	const found = new Map<string, CompiledNode>();
	for (const [path, node] of pipe.byPath)
		if (normalizePath(path) === path && !path.includes(`/${ITEM}`))
			found.set(path, node);
	for (const path of done) {
		for (const at of [path, ...ancestorPaths(path)]) {
			const template = normalizePath(at);
			if (template === at || found.has(at)) continue;
			const node = pipe.byPath.get(template);
			if (node) found.set(at, node);
		}
	}
	return found;
}

/** A strategy not done keeps the case with something done; a when not done keeps running its target. */
function planChoices(
	pipe: CompiledPipe,
	done: ReadonlySet<string>,
): Map<string, string> {
	const choices = new Map<string, string>();
	for (const [at, node] of candidates(pipe, done)) {
		if (done.has(at)) continue;
		const choice = persistOf(node).choice(node, done, at);
		if (choice !== undefined) choices.set(at, choice);
	}
	return choices;
}

/** Drops from done every path within one of the paths to run again (resume's rerun), so they run. */
function forget(
	pipe: CompiledPipe,
	done: Set<string>,
	rerun: readonly string[] | undefined,
): void {
	if (rerun === undefined) return;
	if (!Array.isArray(rerun))
		throw new TypeError("esteira: rerun must be an array of paths");
	for (const path of rerun) {
		if (typeof path !== "string" || path === "" || !nodeAt(pipe, path))
			throw new TypeError(`esteira: unknown path in rerun: "${String(path)}"`);
		for (const at of [...done]) if (isWithin(at, path)) done.delete(at);
	}
}

/**
 * Decodes and plans. A path is done when it is in state, or when its last trail entry is ok, skipped or
 * restored (a step that returned undefined, a when that was skipped: JSON drops undefined), unless an undone
 * node lies within it or it lies within one (see donePaths). A strategy not
 * done with something done below a case keeps that case; a when not done with something done below it keeps
 * running its target. A map stored as its item count (it stopped among its items) is not done: its count goes
 * to counts and its done items are restored one by one. The paths in rerun, and everything within them, are
 * not done: they run again.
 * Throws what decode throws, marked phase "snapshot", and TypeError for a path of rerun the pipe does not have.
 */
export function restorePlan(
	pipe: CompiledPipe,
	snapshot: SnapshotData,
	rerun?: readonly string[],
): RestorePlan {
	const done = donePaths(snapshot);
	forget(pipe, done, rerun);
	const { restored, seed, counts } = restoreValues(pipe, snapshot, done);
	return { restored, choices: planChoices(pipe, done), counts, seed };
}
