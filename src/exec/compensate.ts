/**
 * Compensation (saga): the nodes with an undo that completed in a run, remembered in the order they completed,
 * and the undo calls when the run fails (or when pipe.cancel compensates a snapshot). The undos run one at a
 * time, in reverse order of completion; one that fails is recorded and the others still run. Each undo gets a
 * signal of its own that is never aborted, so an aborted run is compensated too.
 * Late completions: a member of a failed group or the work of a timed-out attempt may ignore its abort and
 * complete after its scope closed. Its result is dropped, but its effect happened, so it is remembered apart
 * (late), and a failing run waits for the work already started under a closed scope before compensating.
 * A retry undoes what the failed attempt completed below the node before the next attempt. Layer: exec.
 */
import { type CompensationFailure, EsteiraError } from "../domain/errors";
import { hasUndo } from "../domain/facts";
import {
	type CompiledNode,
	type Mode,
	type UndoFn,
	undoOf,
} from "../domain/node";
import { isWithin } from "../domain/path";
import type { Clock, Context, PipeEvent, TrailEntry } from "../types";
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

/** What compensation keeps for a run besides f.done, created only when a run needs it. */
interface Saga {
	/** Completions under a closed scope, in the order they came: undone, never returned. */
	readonly late: Done[];
	/** Work started under a scope that closed, still running: a failing run waits for it. */
	readonly pending: Set<Promise<void>>;
	/** Undos that failed before the end of the run (a retry undoing its failed attempt); set by the first such undo. */
	failed: CompensationFailure[] | undefined;
}

const sagas = new WeakMap<Frame, Saga>();

function sagaOf(f: Frame): Saga {
	let saga = sagas.get(f);
	if (saga === undefined) {
		saga = { late: [], pending: new Set(), failed: undefined };
		sagas.set(f, saga);
	}
	return saga;
}

/**
 * Remembers a node that completed with out, when the run compensates and the node has an undo. A node that
 * completes again (a node a resumed run ran again) keeps only its last completion, which moves to the end of
 * the order. A completion under a closed scope (a late one: its result is dropped) is remembered apart, so its
 * effect is undone too when the run fails.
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
	if (undo === undefined) return;
	const entry: Done = { path: node.path, node, undo, level, output: () => out };
	if (isClosed(scope)) {
		sagaOf(f).late.push(entry);
		return;
	}
	done.delete(node.path);
	done.set(node.path, entry);
}

/**
 * Keeps work that node started under a scope that just closed (a member of a failed group, a timed-out
 * attempt), so a failing run waits for it before compensating. Only when the node may complete something with
 * an undo: a hung node without any does not hold the failure back.
 */
export function awaitLate(
	f: Frame,
	node: CompiledNode,
	work: PromiseLike<unknown>,
): void {
	if (f.done === undefined || (!hasUndo(node) && f.replace === undefined))
		return;
	const pending = sagaOf(f).pending;
	const settled: Promise<void> = Promise.resolve(work).then(noop, noop);
	pending.add(settled);
	settled.then(() => pending.delete(settled));
}

/** Resolves once the late work kept by awaitLate has settled (including work it started meanwhile). */
export function settleLate(f: Frame): Maybe<void> {
	const pending = sagas.get(f)?.pending;
	if (pending === undefined || pending.size === 0) return undefined;
	return Promise.all([...pending]).then(() => settleLate(f));
}

/** Everything a failing run compensates: f.done, then the late completions; empty when it does not compensate. */
export function remembered(f: Frame): Done[] {
	const done = f.done;
	if (done === undefined) return [];
	const late = sagas.get(f)?.late ?? [];
	return late.length === 0 ? [...done.values()] : [...done.values(), ...late];
}

/**
 * The undos that failed before the end of the run (a retry that undid its failed attempt): empty when they all
 * succeeded, undefined when nothing was undone before.
 */
export function earlierFailures(
	f: Frame,
): readonly CompensationFailure[] | undefined {
	return sagas.get(f)?.failed;
}

/**
 * Before attempt n + 1 of node: undoes what the failed attempt completed below it (late completions included),
 * last first, and forgets it, so the next attempt starts from a clean slate. Failed undos are kept for
 * failureOf(error).compensation of the run.
 */
export function compensateBelow(f: Frame, node: CompiledNode): Maybe<void> {
	const done = f.done;
	if (done === undefined) return undefined;
	const below = (entry: Done) =>
		entry.path !== node.path && isWithin(entry.path, node.path);
	const list = [...done.values()].filter(below);
	const saga = sagas.get(f);
	if (saga) list.push(...takeWhere(saga.late, below));
	if (list.length === 0) return undefined;
	for (const entry of list) done.delete(entry.path);
	return chain(compensate(f, list), ({ failed }) => {
		const saga = sagaOf(f);
		saga.failed = [...(saga.failed ?? []), ...failed];
	});
}

/** Removes from list the entries that match, and returns them. */
function takeWhere(list: Done[], match: (entry: Done) => boolean): Done[] {
	const taken = list.filter(match);
	if (taken.length > 0) {
		const kept = list.filter((entry) => !match(entry));
		list.splice(0, list.length, ...kept);
	}
	return taken;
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
	const event: Extract<PipeEvent, { type: "node:undo" }> = {
		type: "node:undo",
		runId: env.runId,
		path: entry.path,
		status,
		duration,
		at: env.clock.now(),
	};
	if (status === "error") event.error = error;
	sink.emit(event, undefined, entry.node);
}
