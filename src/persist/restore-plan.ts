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
import type { SnapshotData } from "../types";
import { persistOf } from "./kinds";
import { isExcluded, type Seed } from "./snapshot";

/** What resume gives the executor. */
export interface RestorePlan {
	/** Decoded values; presence (not value) marks a node as done. */
	readonly restored: ReadonlyMap<string, unknown>;
	/** Strategy path -> case name; when path -> "then". */
	readonly choices: ReadonlyMap<string, string>;
	/** For createCheckpoint, so restored values are not encoded again. */
	readonly seed: Seed;
}

const DONE = new Set(["ok", "skipped", "restored"]);

/** Paths done in the snapshot: in state, or with a last trail entry ok, skipped or restored. */
function donePaths(snapshot: SnapshotData): Set<string> {
	const lastStatus = new Map<string, string>();
	for (const entry of snapshot.trail) lastStatus.set(entry.path, entry.status);
	const done = new Set<string>(Object.keys(snapshot.state));
	for (const [path, status] of lastStatus) if (DONE.has(status)) done.add(path);
	return done;
}

/** Decodes one stored value; what decode throws is marked phase "snapshot". */
function decodeValue(
	pipe: CompiledPipe,
	node: CompiledNode,
	path: string,
	encoded: unknown,
): unknown {
	const decode = optionsOf(node)?.decode;
	if (!decode) return encoded;
	try {
		return decode(encoded);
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

/** Decodes every done path; drops from done the ones that are not nodes to restore (mutates done). */
function restoreValues(
	pipe: CompiledPipe,
	snapshot: SnapshotData,
	done: Set<string>,
): {
	restored: Map<string, unknown>;
	seed: Map<string, { raw: unknown; encoded: unknown }>;
} {
	const restored = new Map<string, unknown>();
	const seed = new Map<string, { raw: unknown; encoded: unknown }>();
	for (const path of [...done]) {
		const node = pipe.byPath.get(path);
		if (
			node === undefined ||
			path === "" ||
			!persistOf(node).stored ||
			isExcluded(pipe, path)
		) {
			done.delete(path);
		} else if (!Object.hasOwn(snapshot.state, path)) {
			restored.set(path, undefined);
		} else {
			const encoded = snapshot.state[path];
			const value = decodeValue(pipe, node, path, encoded);
			restored.set(path, value);
			seed.set(path, { raw: value, encoded });
		}
	}
	return { restored, seed };
}

/** A strategy not done keeps the case with something done; a when not done keeps running its target. */
function planChoices(
	pipe: CompiledPipe,
	done: ReadonlySet<string>,
): Map<string, string> {
	const choices = new Map<string, string>();
	for (const node of pipe.byPath.values()) {
		if (done.has(node.path)) continue;
		const choice = persistOf(node).choice(node, done);
		if (choice !== undefined) choices.set(node.path, choice);
	}
	return choices;
}

/**
 * Decodes and plans. A path is done when it is in state, or when its last trail entry is ok, skipped or
 * restored (a step that returned undefined, a when that was skipped: JSON drops undefined). A strategy not
 * done with something done below a case keeps that case; a when not done with something done below it keeps
 * running its target. Throws what decode throws, marked phase "snapshot".
 */
export function restorePlan(
	pipe: CompiledPipe,
	snapshot: SnapshotData,
): RestorePlan {
	const done = donePaths(snapshot);
	const { restored, seed } = restoreValues(pipe, snapshot, done);
	return { restored, choices: planChoices(pipe, done), seed };
}
