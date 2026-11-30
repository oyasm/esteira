/**
 * Compensation (saga): the nodes with an undo that completed in a run, remembered in the order they completed,
 * and the undo calls when the run fails (or when pipe.cancel compensates a snapshot). The undos run one at a
 * time, in reverse order of completion; one that fails is recorded and the others still run. Each undo gets a
 * signal of its own that is never aborted, so an aborted run is compensated too. Layer: exec.
 */
import { type CompensationFailure, EsteiraError } from "../domain/errors";
import {
	type CompiledNode,
	type Mode,
	type UndoFn,
	undoOf,
} from "../domain/node";
import type { Clock, Context, TrailEntry } from "../types";
import type { Sink } from "./hooks";
import { isClosed, type Scope } from "./scope";
import type { Frame } from "./state";
import { chain, isThenable, type Maybe, noop, tryChain } from "./util";

/** The level a compensated node ran in, as its undo sees it: the state, the parent, the pipe and the item index. */
export interface UndoLevel {
	readonly state: unknown;
	readonly parent: unknown;
	readonly pipe: string;
	readonly index?: number;
}

/** A completed node with an undo, as compensation calls it. */
export interface Done {
	/** The path the node completed at (an item path inside a map). */
	readonly path: string;
	/** The node, for the capture policy of its events. */
	readonly node: CompiledNode;
	readonly undo: UndoFn;
	readonly level: UndoLevel;
	/** The output of the node; from a snapshot, decoded when called (what decode throws fails the undo). */
	output(): unknown;
}

/** What compensation needs from a run: the mode, the run id, the clock, and where events and the trail go. */
export interface UndoEnv {
	readonly mode: Mode;
	readonly runId: string;
	readonly clock: Clock;
	readonly sink: Sink | undefined;
	readonly trail: TrailEntry[] | undefined;
}

/** The outcome of a compensation: the paths undone, in the order they were, and the undos that failed. */
export interface Compensation {
	readonly compensated: string[];
	readonly failed: CompensationFailure[];
}

/**
 * Remembers a node that completed with out, when the run compensates and the node has an undo. A node that
 * completes again (a retried parent, a node a resumed run ran again) keeps only its last completion, which
 * moves to the end of the order. Nothing is remembered from a closed scope: its late results are dropped.
 */
export function remember(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	level: UndoLevel,
	out: unknown,
): void {
	const done = f.done;
	if (done === undefined) return;
	const undo = undoOf(node);
	if (undo === undefined || isClosed(scope)) return;
	done.delete(node.path);
	done.set(node.path, {
		path: node.path,
		node,
		undo,
		level,
		output: () => out,
	});
}

/** A never aborted signal for the undos: the compensation of an aborted run must still run. */
const UNDO_SIGNAL: AbortSignal = new AbortController().signal;

/** Runs the undo of each node, last completed first, one at a time. Never throws: failures are returned. */
export function compensate(
	env: UndoEnv,
	done: Iterable<Done>,
): Maybe<Compensation> {
	const list = [...done].reverse();
	const result: Compensation = { compensated: [], failed: [] };
	const next = (index: number): Maybe<Compensation> => {
		const entry = list[index];
		if (entry === undefined) return result;
		return chain(undoOne(env, entry, result), () => next(index + 1));
	};
	return next(0);
}

/** One undo: node:undo "ok" and a trail entry "undone", or node:undo "error" and a failure in result. */
function undoOne(env: UndoEnv, entry: Done, result: Compensation): Maybe<void> {
	const start = env.clock.now();
	return tryChain(
		() => callUndo(env, entry),
		() => {
			const duration = env.clock.now() - start;
			result.compensated.push(entry.path);
			env.trail?.push({
				path: entry.path,
				status: "undone",
				duration,
				attempts: 1,
			});
			emitUndo(env, entry, "ok", duration);
		},
		(error) => {
			result.failed.push({ path: entry.path, error });
			emitUndo(env, entry, "error", env.clock.now() - start, error);
		},
	);
}

/** Calls the undo with the output, the state and a fresh ctx; in a sync run a thenable is a sync violation. */
function callUndo(env: UndoEnv, entry: Done): Maybe<unknown> {
	const value = entry.undo(
		entry.output(),
		entry.level.state,
		contextOf(env, entry),
	);
	if (!isThenable(value)) return value;
	if (env.mode === "sync") {
		value.then(undefined, noop);
		throw new EsteiraError("sync-violation", {
			path: entry.path,
			reason: "promise",
		});
	}
	return value;
}

function contextOf(env: UndoEnv, entry: Done): Context<unknown> {
	const { level } = entry;
	const ctx: Context<unknown> = {
		signal: UNDO_SIGNAL,
		attempt: 1,
		path: entry.path,
		runId: env.runId,
		pipe: level.pipe,
		parent: level.parent,
		trail: env.trail ?? [],
	};
	if (level.index !== undefined) ctx.index = level.index;
	return Object.freeze(ctx);
}

function emitUndo(
	env: UndoEnv,
	entry: Done,
	status: "ok" | "error",
	duration: number,
	error?: unknown,
): void {
	const sink = env.sink;
	if (!sink) return;
	sink.emit(
		status === "ok"
			? {
					type: "node:undo",
					runId: env.runId,
					path: entry.path,
					status,
					duration,
					at: env.clock.now(),
				}
			: {
					type: "node:undo",
					runId: env.runId,
					path: entry.path,
					status,
					duration,
					error,
					at: env.clock.now(),
				},
		undefined,
		entry.node,
	);
}
