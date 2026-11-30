/**
 * resume (0.2): validates a snapshot against the pipe, decodes its values and runs the rest of the run.
 * Completed nodes are skipped as "restored" (by presence in Internal.restored), the case a strategy had
 * chosen and the target of a when in progress are kept (Internal.choices), and the run keeps the runId of
 * the snapshot.
 *
 * Layer: persist
 */

import {
	EsteiraError,
	type EsteiraErrorDetails,
	failureOf,
	markFailure,
} from "../domain/errors";
import {
	type CompiledNode,
	type CompiledPipe,
	optionsOf,
	type StrategyNode,
} from "../domain/node";
import { versionOf } from "../domain/version";
import { execute } from "../exec/driver-async";
import { executeSync } from "../exec/driver-sync";
import type { AnyRunOptions, Internal, Prepare } from "../exec/hooks";
import type { SnapshotData, TrailEntry } from "../types";
import { createCheckpoint, isExcluded, type Seed } from "./snapshot";

/** Builds the EsteiraError "snapshot-mismatch" that resume throws, with its own message. */
function mismatch(
	details: EsteiraErrorDetails["snapshot-mismatch"],
	message: string,
): EsteiraError<"snapshot-mismatch"> {
	return new EsteiraError("snapshot-mismatch", details, message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function isPlain(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function shape(message: string): EsteiraError<"snapshot-mismatch"> {
	return mismatch({ reason: "shape" }, `esteira: ${message}`);
}

/** True for a path that names a top-level stage (any branch of a parallel group). */
function isStageKey(pipe: CompiledPipe, key: string): boolean {
	for (const stage of pipe.root.stages) {
		if (stage.kind === "parallel") {
			if (stage.stages.some((branch) => branch.path === key)) return true;
		} else if (stage.path === key) return true;
	}
	return false;
}

const isTrailEntry = (entry: unknown): entry is TrailEntry =>
	isRecord(entry) &&
	typeof entry.path === "string" &&
	typeof entry.status === "string";

/** Type guard for the plain shape of a snapshot (the pipe is not consulted). */
function isSnapshotData(snapshot: unknown): snapshot is SnapshotData {
	return (
		isRecord(snapshot) &&
		typeof snapshot.pipe === "string" &&
		typeof snapshot.version === "string" &&
		typeof snapshot.runId === "string" &&
		(snapshot.at === null || typeof snapshot.at === "string") &&
		isPlain(snapshot.state) &&
		Array.isArray(snapshot.trail) &&
		snapshot.trail.every(isTrailEntry)
	);
}

/** Reports the first field that breaks the shape, with its own message. */
function shapeError(snapshot: unknown): EsteiraError<"snapshot-mismatch"> {
	if (!isRecord(snapshot)) return shape("a snapshot must be an object");
	for (const key of ["pipe", "version", "runId"] as const) {
		if (typeof snapshot[key] !== "string")
			return shape(`snapshot.${key} must be a string`);
	}
	if (snapshot.at !== null && typeof snapshot.at !== "string")
		return shape("snapshot.at must be a string or null");
	if (!isPlain(snapshot.state))
		return shape("snapshot.state must be a plain object");
	return shape("snapshot.trail must be an array of { path, status }");
}

/** Checks that the snapshot was taken from this pipe, at this version, with paths the pipe has. */
function checkAgainstPipe(pipe: CompiledPipe, data: SnapshotData): void {
	if (data.pipe !== pipe.name) {
		throw mismatch(
			{ reason: "pipe", expected: pipe.name, actual: data.pipe },
			`esteira: snapshot of pipe "${data.pipe}" cannot resume pipe "${pipe.name}"`,
		);
	}
	const version = versionOf(pipe);
	if (data.version !== version) {
		throw mismatch(
			{ reason: "version", expected: version, actual: data.version },
			`esteira: snapshot version ${data.version} does not match pipe "${pipe.name}" (${version}): its structure changed`,
		);
	}
	for (const path of Object.keys(data.state)) {
		const node = pipe.byPath.get(path);
		if (node === undefined || node.kind === "parallel" || path === "") {
			throw mismatch(
				{ reason: "path", path },
				`esteira: snapshot.state has "${path}", which is not a node of pipe "${pipe.name}"`,
			);
		}
	}
	if (data.at !== null && !isStageKey(pipe, data.at)) {
		throw mismatch(
			{ reason: "path", path: data.at },
			`esteira: snapshot.at "${data.at}" is not a top-level step of pipe "${pipe.name}"`,
		);
	}
}

/** Checks a snapshot against the pipe; throws EsteiraError "snapshot-mismatch", or returns it typed as plain data. */
export function validateSnapshot(
	pipe: CompiledPipe,
	snapshot: unknown,
): SnapshotData {
	if (!isSnapshotData(snapshot)) throw shapeError(snapshot);
	checkAgainstPipe(pipe, snapshot);
	return snapshot;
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
			node.kind === "parallel" ||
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

/** True when something done is strictly below the node. */
const hasDoneBelow = (
	done: ReadonlySet<string>,
	node: CompiledNode,
): boolean => {
	for (const path of done) if (isBelow(path, node)) return true;
	return false;
};

/** True when the node itself is done or something done is below it. */
const hasDoneAtOrBelow = (
	done: ReadonlySet<string>,
	node: CompiledNode,
): boolean => done.has(node.path) || hasDoneBelow(done, node);

/** The case of a strategy that has something done, if any. */
function chosenCase(
	done: ReadonlySet<string>,
	node: StrategyNode,
): string | undefined {
	const cases = Object.entries(node.cases);
	if (node.otherwise) cases.push([node.otherwise.name, node.otherwise]);
	return cases.find(([, c]) => hasDoneAtOrBelow(done, c))?.[0];
}

/** A strategy not done keeps the case with something done; a when not done keeps running its target. */
function planChoices(
	pipe: CompiledPipe,
	done: ReadonlySet<string>,
): Map<string, string> {
	const choices = new Map<string, string>();
	for (const node of pipe.byPath.values()) {
		if (done.has(node.path)) continue;
		if (node.kind === "strategy") {
			const name = chosenCase(done, node);
			if (name !== undefined) choices.set(node.path, name);
		} else if (node.kind === "when" && hasDoneBelow(done, node)) {
			choices.set(node.path, "then");
		}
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

/** Validates the snapshot; a mismatch is marked phase "snapshot" before it is thrown. */
function validateMarked(pipe: CompiledPipe, snapshot: unknown): SnapshotData {
	try {
		return validateSnapshot(pipe, snapshot);
	} catch (error) {
		const path =
			error instanceof EsteiraError && error.code === "snapshot-mismatch"
				? (error.details.path ?? "")
				: "";
		markFailure(error, {
			pipe: pipe.name,
			path,
			attempt: 0,
			phase: "snapshot",
		});
		throw error;
	}
}

/** Runs the rest of the run; restored nodes take no snapshot, so until a step completes the last one is the resumed one. */
function runRest(
	prepare: Prepare,
	pipe: CompiledPipe,
	data: SnapshotData,
	options: AnyRunOptions,
	extra: Internal | undefined,
): unknown {
	const plan = restorePlan(pipe, data);
	const runOptions: AnyRunOptions = {
		...options,
		runId: options.runId ?? data.runId,
	};
	const hooks: Internal = {
		restored: plan.restored,
		choices: plan.choices,
		resumed: true,
	};
	const checkpoint = createCheckpoint(pipe, runOptions, plan.seed);
	if (checkpoint) hooks.checkpoint = checkpoint;
	const internal = prepare(pipe, runOptions, { ...hooks, ...extra });
	const keep = (error: unknown): never => {
		const info = failureOf(error);
		if (internal.checkpoint && info && info.snapshot === undefined)
			markFailure(error, { ...info, snapshot: data });
		throw error;
	};
	if (pipe.mode === "sync") {
		try {
			return executeSync(pipe, data.input, runOptions, internal);
		} catch (error) {
			return keep(error);
		}
	}
	return execute(pipe, data.input, runOptions, internal).then(undefined, keep);
}

function resumeWith(
	prepare: Prepare,
	pipe: CompiledPipe,
	snapshot: unknown,
	options: AnyRunOptions,
	extra?: Internal,
): unknown {
	const go = (): unknown =>
		runRest(prepare, pipe, validateMarked(pipe, snapshot), options, extra);
	if (pipe.mode === "sync") return go();
	try {
		return go();
	} catch (error) {
		return Promise.reject(error);
	}
}
