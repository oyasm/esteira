/**
 * resume (0.2): validates a snapshot against the pipe, decodes its values and runs the rest of the run.
 * Completed nodes are skipped as "restored" (by presence in Internal.restored), the case a strategy had
 * chosen and the target of a when in progress are kept (Internal.choices), and the run keeps the runId of
 * the snapshot.
 */

import { failureOf, markFailure } from "../domain/errors";
import {
	type CompiledNode,
	type CompiledPipe,
	optionsOf,
} from "../domain/node";
import { versionOf } from "../domain/version";
import { execute } from "../exec/driver-async";
import { executeSync } from "../exec/driver-sync";
import type { AnyRunOptions, Internal, Prepare } from "../exec/hooks";
import type { SnapshotData, TrailEntry } from "../types";
import { createCheckpoint, isExcluded, type Seed } from "./snapshot";

export type SnapshotMismatchReason = "shape" | "pipe" | "version" | "path";

/** A snapshot that this pipe cannot resume: wrong shape, other pipe, other structure, or unknown path. */
export class SnapshotMismatch extends Error {
	override readonly name = "SnapshotMismatch";
	readonly reason: SnapshotMismatchReason;
	/** Pipe name or version expected by the pipe. */
	readonly expected?: string;
	/** What the snapshot has. */
	readonly actual?: string;
	/** For "path" (and "shape" of a state entry): the offending path. */
	readonly path?: string;
	constructor(
		reason: SnapshotMismatchReason,
		message: string,
		details: { expected?: string; actual?: string; path?: string } = {},
	) {
		super(message);
		this.reason = reason;
		if (details.expected !== undefined) this.expected = details.expected;
		if (details.actual !== undefined) this.actual = details.actual;
		if (details.path !== undefined) this.path = details.path;
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function isPlain(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function shape(message: string): SnapshotMismatch {
	return new SnapshotMismatch("shape", `esteira: ${message}`);
}

/** True for a path that names a top-level stage (any branch of a parallel group). */
function isStageKey(pipe: CompiledPipe, key: string): boolean {
	for (const stage of pipe.root.stages ?? []) {
		if (stage.kind === "parallel") {
			if (stage.stages?.some((branch) => branch.path === key)) return true;
		} else if (stage.path === key) return true;
	}
	return false;
}

/** Checks a snapshot against the pipe; throws SnapshotMismatch, or returns it typed as plain data. */
export function validateSnapshot(
	pipe: CompiledPipe,
	snapshot: unknown,
): SnapshotData {
	if (!isRecord(snapshot)) throw shape("a snapshot must be an object");
	for (const key of ["pipe", "version", "runId"] as const) {
		if (typeof snapshot[key] !== "string")
			throw shape(`snapshot.${key} must be a string`);
	}
	if (snapshot.at !== null && typeof snapshot.at !== "string")
		throw shape("snapshot.at must be a string or null");
	if (!isPlain(snapshot.state))
		throw shape("snapshot.state must be a plain object");
	const trail = snapshot.trail;
	if (
		!Array.isArray(trail) ||
		!trail.every(
			(entry) =>
				isRecord(entry) &&
				typeof entry.path === "string" &&
				typeof entry.status === "string",
		)
	) {
		throw shape("snapshot.trail must be an array of { path, status }");
	}
	const data = snapshot as unknown as SnapshotData;
	if (data.pipe !== pipe.name) {
		throw new SnapshotMismatch(
			"pipe",
			`esteira: snapshot of pipe "${data.pipe}" cannot resume pipe "${pipe.name}"`,
			{ expected: pipe.name, actual: data.pipe },
		);
	}
	const version = versionOf(pipe);
	if (data.version !== version) {
		throw new SnapshotMismatch(
			"version",
			`esteira: snapshot version ${data.version} does not match pipe "${pipe.name}" (${version}): its structure changed`,
			{ expected: version, actual: data.version },
		);
	}
	for (const path of Object.keys(data.state)) {
		const node = pipe.byPath.get(path);
		if (node === undefined || node.kind === "parallel" || path === "") {
			throw new SnapshotMismatch(
				"path",
				`esteira: snapshot.state has "${path}", which is not a node of pipe "${pipe.name}"`,
				{ path },
			);
		}
	}
	if (data.at !== null && !isStageKey(pipe, data.at)) {
		throw new SnapshotMismatch(
			"path",
			`esteira: snapshot.at "${data.at}" is not a top-level step of pipe "${pipe.name}"`,
			{ path: data.at },
		);
	}
	return data;
}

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

const isBelow = (path: string, node: CompiledNode): boolean =>
	path.startsWith(`${node.path}/`) || path.startsWith(`${node.path}:`);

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
	const state = snapshot.state;
	const lastStatus = new Map<string, string>();
	for (const entry of snapshot.trail as readonly TrailEntry[])
		lastStatus.set(entry.path, entry.status);
	const done = new Set<string>(Object.keys(state));
	for (const [path, status] of lastStatus) if (DONE.has(status)) done.add(path);
	const restored = new Map<string, unknown>();
	const seed = new Map<string, { raw: unknown; encoded: unknown }>();
	for (const path of done) {
		const node = pipe.byPath.get(path);
		if (
			node === undefined ||
			path === "" ||
			node.kind === "parallel" ||
			isExcluded(pipe, path)
		) {
			done.delete(path);
			continue;
		}
		if (!Object.hasOwn(state, path)) {
			restored.set(path, undefined);
			continue;
		}
		const encoded = state[path];
		const decode = optionsOf(node)?.decode;
		let value = encoded;
		if (decode) {
			try {
				value = decode(encoded);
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
		restored.set(path, value);
		seed.set(path, { raw: value, encoded });
	}
	const choices = new Map<string, string>();
	const anyBelow = (node: CompiledNode, self: boolean): boolean => {
		for (const path of done)
			if ((self && path === node.path) || isBelow(path, node)) return true;
		return false;
	};
	for (const node of pipe.byPath.values()) {
		if (done.has(node.path)) continue;
		if (node.kind === "strategy") {
			const cases = Object.entries(node.cases ?? {});
			if (node.otherwise) cases.push([node.otherwise.name, node.otherwise]);
			for (const [name, c] of cases) {
				if (anyBelow(c, true)) {
					choices.set(node.path, name);
					break;
				}
			}
		} else if (node.kind === "when" && anyBelow(node, false)) {
			choices.set(node.path, "then");
		}
	}
	return { restored, choices, seed };
}

/**
 * resume: validates the snapshot, decodes it and runs the rest with the runId of the snapshot
 * (unless options.runId is given). Async pipes reject (never throw); sync pipes throw. extra: more hooks
 * for the run (tests pass a sink here).
 */
export type Resume = (
	pipe: CompiledPipe,
	snapshot: unknown,
	options?: AnyRunOptions,
	extra?: Internal,
) => unknown;

/** Builds resume over the prepare of the composition root (the sink and checkpoint factories are not persist's). */
export function createResume(prepare: Prepare): Resume {
	return (pipe, snapshot, options = {}, extra) =>
		resumeWith(prepare, pipe, snapshot, options, extra);
}

function resumeWith(
	prepare: Prepare,
	pipe: CompiledPipe,
	snapshot: unknown,
	options: AnyRunOptions,
	extra?: Internal,
): unknown {
	const go = (): unknown => {
		let data: SnapshotData;
		try {
			data = validateSnapshot(pipe, snapshot);
		} catch (error) {
			markFailure(error, {
				pipe: pipe.name,
				path: (error as SnapshotMismatch).path ?? "",
				attempt: 0,
				phase: "snapshot",
			});
			throw error;
		}
		const plan = restorePlan(pipe, data);
		const runOptions: AnyRunOptions = {
			...options,
			runId: options?.runId ?? data.runId,
		};
		const hooks: Internal = {
			restored: plan.restored,
			choices: plan.choices,
			resumed: true,
		};
		const checkpoint = createCheckpoint(pipe, runOptions, plan.seed);
		if (checkpoint) hooks.checkpoint = checkpoint;
		const internal = prepare(pipe, runOptions, { ...hooks, ...extra });
		// Restored nodes take no snapshot: until a step completes, the last snapshot is the one resumed from.
		const keep = (error: unknown): never => {
			const info = failureOf(error);
			if (internal.checkpoint && info && info.snapshot === undefined)
				markFailure(error, { ...info, snapshot });
			throw error;
		};
		if (pipe.mode === "sync") {
			try {
				return executeSync(pipe, data.input, runOptions, internal);
			} catch (error) {
				return keep(error);
			}
		}
		return execute(pipe, data.input, runOptions, internal).then(
			undefined,
			keep,
		);
	};
	if (pipe.mode === "sync") return go();
	try {
		return go();
	} catch (error) {
		return Promise.reject(error);
	}
}
