/**
 * The frame of one run, shared by the async and the sync drivers: hooks, clock, trail, outputs and the
 * facts that decide the fast path. Layer: exec.
 * Nothing here is built when nobody asked for it: without a sink, gate, checkpoint, restore, replace and
 * functions that declare ctx, a run takes the fast path and creates no object per node.
 */
import { compileNode } from "../declare/compile";
import { kindOf } from "../domain/kinds";
import { type CompiledNode, type CompiledPipe, undoOf } from "../domain/node";
import { lastSegment, normalizePath } from "../domain/path";
import type { SuspendedWait } from "../domain/snapshot";
import type { Clock, Context, Mode, TrailEntry } from "../types";
import { systemClock } from "./clock";
import type { Done } from "./compensate";
import type { AnyRunOptions, Internal, Sink } from "./hooks";
import type { Scope } from "./scope";
import { newRunId } from "./util";

export type State = Record<string, unknown>;

/** A node that has started and not ended (tracked only when there is a trail). */
export interface Active {
	readonly node: CompiledNode;
	readonly scope: Scope;
	readonly start: number;
	readonly attempt: number;
}

/** One level of a pipe: its state, the state of the pipe that mounts it, and the name of the pipe. */
export interface Level {
	readonly state: State;
	readonly parent: unknown;
	readonly pipe: string;
	/** In a map item and the levels inside it: the index of the item (ctx.index). */
	readonly index?: number;
	/**
	 * The level of a map item ({ input: item }): a pipe mounted here without from gets the item as entry, and
	 * every pipe mounted here gets the parent of this level (the state around the map) as parent.
	 */
	readonly item?: true;
	/** Shared ctx of the fast path, created on first use. */
	ctx?: Context<unknown>;
}

/** One per run. Fields that are undefined mean that nobody asked for them. */
export interface Frame {
	readonly pipe: CompiledPipe;
	readonly mode: Mode;
	readonly runId: string;
	/** Entry of the root pipe. */
	readonly input: unknown;
	readonly clock: Clock;
	readonly root: Scope;
	readonly resumed: boolean;
	readonly sink: Sink | undefined;
	readonly gate: Internal["gate"];
	/** RunOptions.around, when given. */
	readonly around: AnyRunOptions["around"];
	/** RunOptions.retry is false: no node retries. */
	readonly noRetry: boolean;
	readonly checkpoint: Internal["checkpoint"];
	/** Builds the snapshot of a suspended run: set for pipes that have a wait. */
	readonly suspend: Internal["suspend"];
	readonly restored: ReadonlyMap<string, unknown> | undefined;
	readonly choices: ReadonlyMap<string, string> | undefined;
	/** resume: map path -> length of the list the snapshot saw. */
	readonly counts: ReadonlyMap<string, number> | undefined;
	/** resume: payload of each signal by the path of its wait. */
	readonly signals: ReadonlyMap<string, unknown> | undefined;
	/** resume: the waits the snapshot stopped at, by path (a wait still without a signal keeps its token). */
	readonly waiting: ReadonlyMap<string, SuspendedWait> | undefined;
	/** The waits that suspended in this run, by path, in the order they suspended; created by the first one. */
	suspended: Map<string, SuspendedWait> | undefined;
	readonly replace: ReadonlyMap<string, Replacing> | undefined;
	/** Ended nodes, in order: with a sink, gate or checkpoint, or when a function declares ctx. */
	readonly trail: TrailEntry[] | undefined;
	/**
	 * The completed nodes that have an undo, by path, in the order they completed (resume seeds it with the
	 * ones of the snapshot): only when the pipe has an undo and the run compensates.
	 */
	readonly done: Map<string, Done> | undefined;
	/** Every output that entered a state, by path: only with a checkpoint. */
	readonly outputs: Map<string, unknown> | undefined;
	/** Chain that serializes checkpoint calls and the changes to outputs (async only). */
	queue: Promise<void> | undefined;
	/** Last value returned by the checkpoint, for failureOf(error).snapshot. */
	lastSnapshot: unknown;
	/** Errors that must not be retried (they came from the checkpoint). */
	readonly fatal: Set<unknown>;
	/** The sequence loop may run plain function steps inline. */
	readonly fast: boolean;
	/** clock.now() is needed (sink or trail). */
	readonly timed: boolean;
	/** Started nodes not yet ended, by token, in start order: only with a trail. */
	readonly active: Map<object, Active> | undefined;
	/** Strategy path -> chosen key, until the strategy node ends: only with a trail. */
	readonly chosen: Map<string, string> | undefined;
}

const NEVER_ABORTED: AbortSignal = new AbortController().signal;
export const EMPTY_TRAIL: readonly TrailEntry[] = Object.freeze([]);

/** Builds the frame of a run; validates replace (throws TypeError before anything runs). */
export function createFrame(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal: Internal | undefined,
	mode: Mode,
): Frame {
	const replace = compileReplace(pipe, options.replace);
	const trail = needsTrail(pipe, internal, replace) ? [] : undefined;
	const done = compensates(pipe, options, replace)
		? new Map((internal?.compensations ?? []).map((d) => [d.path, d]))
		: undefined;
	let runId = options.runId;
	return {
		pipe,
		mode,
		// Created on first read: the fast path may never need it.
		get runId() {
			runId ??= newRunId();
			return runId;
		},
		input,
		clock: options.clock ?? systemClock,
		root: rootScope(options.signal),
		resumed: internal?.resumed === true,
		sink: internal?.sink,
		gate: internal?.gate,
		around: options.around,
		noRetry: options.retry === false,
		checkpoint: internal?.checkpoint,
		suspend: internal?.suspend,
		restored: internal?.restored,
		choices: internal?.choices,
		counts: internal?.counts,
		signals: internal?.signals,
		waiting: internal?.waiting,
		suspended: undefined,
		replace,
		trail,
		done,
		outputs: internal?.checkpoint ? new Map() : undefined,
		queue: undefined,
		lastSnapshot: undefined,
		fatal: new Set(),
		fast:
			trail === undefined &&
			!resuming(internal) &&
			replace === undefined &&
			options.around === undefined &&
			done === undefined,
		timed: trail !== undefined,
		active: trail ? new Map() : undefined,
		chosen: trail ? new Map() : undefined,
	};
}

/**
 * The trail is recorded when somebody observes the run (sink, gate, checkpoint), reads ctx.trail, or may
 * suspend (the snapshot of a suspended run carries it).
 */
function needsTrail(
	pipe: CompiledPipe,
	internal: Internal | undefined,
	replace: ReadonlyMap<string, Replacing> | undefined,
): boolean {
	return (
		internal?.sink !== undefined ||
		internal?.gate !== undefined ||
		internal?.checkpoint !== undefined ||
		usesCtx(pipe, replace) ||
		analyze(pipe).waits
	);
}

function usesCtx(
	pipe: CompiledPipe,
	replace: ReadonlyMap<string, Replacing> | undefined,
): boolean {
	if (analyze(pipe).usesCtx) return true;
	return (
		replace !== undefined &&
		[...replace.values()].some((found) => declaresCtx(found.node))
	);
}

/**
 * The run remembers the nodes it may compensate: some node of the pipe (or a replacement) has an undo, and
 * RunOptions.compensate is not false.
 */
function compensates(
	pipe: CompiledPipe,
	options: AnyRunOptions,
	replace: ReadonlyMap<string, Replacing> | undefined,
): boolean {
	if (options.compensate === false) return false;
	if (analyze(pipe).undos) return true;
	return (
		replace !== undefined &&
		[...replace.values()].some((found) => hasUndo(found.node))
	);
}

/** Restored outputs, preset choices or item counts: a resume, which the fast path does not handle. */
function resuming(internal: Internal | undefined): boolean {
	return (
		internal?.restored !== undefined ||
		internal?.choices !== undefined ||
		internal?.counts !== undefined ||
		internal?.signals !== undefined ||
		internal?.waiting !== undefined
	);
}

function rootScope(signal: AbortSignal | undefined): Scope {
	return {
		signal: signal ?? NEVER_ABORTED,
		parent: undefined,
		closed: false,
		noRestore: false,
	};
}

/**
 * A replacement of RunOptions.replace: the value compiled at the path it was given for, and compiled again
 * at the path of each map item it stands for (a template path "items/~/x" replaces x in every item).
 */
export interface Replacing {
	readonly node: CompiledNode;
	at(original: CompiledNode): CompiledNode;
}

function replacing(
	pipe: CompiledPipe,
	value: unknown,
	original: CompiledNode,
): Replacing {
	const compile = (at: CompiledNode) =>
		compileNode(value, {
			name: at.name,
			path: at.path,
			mode: at.mode,
			pipe: pipe.name,
		});
	const node = compile(original);
	const items = new Map<string, CompiledNode>();
	return {
		node,
		at(item) {
			let found = items.get(item.path);
			if (!found) {
				found = compile(item);
				items.set(item.path, found);
			}
			return found;
		},
	};
}

function compileReplace(
	pipe: CompiledPipe,
	replace: AnyRunOptions["replace"],
): ReadonlyMap<string, Replacing> | undefined {
	if (replace === undefined || replace === null) return undefined;
	const out = new Map<string, Replacing>();
	for (const [path, value] of Object.entries(replace as object)) {
		if (value === undefined) continue;
		const template = pipe.byPath.get(normalizePath(path));
		if (template === undefined || path === "") {
			throw new TypeError(`esteira: unknown path in replace: "${path}"`);
		}
		const original =
			template.path === path
				? template
				: { ...template, name: lastSegment(path), path };
		const found = replacing(pipe, value, original);
		// A wait needs the hooks a pipe gets only when it declares one (the trail, the outputs, the snapshot).
		if (hasWait(found.node) && !analyze(pipe).waits)
			throw new TypeError(
				`esteira: replace cannot put a wait at "${path}" in a pipe that has none`,
			);
		out.set(path, found);
	}
	return out.size > 0 ? out : undefined;
}

/** Static facts about a compiled pipe, computed once. */
export interface Analysis {
	/** Some function declares the ctx parameter, so ctx.trail must be recorded. */
	readonly usesCtx: boolean;
	/** Some node is a wait: the run may suspend, so its trail is recorded. */
	readonly waits: boolean;
	/** Some node has an undo: a failed run compensates. */
	readonly undos: boolean;
}

const analyses = new WeakMap<CompiledPipe, Analysis>();

/** Analyzes a compiled pipe once (cached). */
export function analyze(pipe: CompiledPipe): Analysis {
	let found = analyses.get(pipe);
	if (!found) {
		found = Object.freeze({
			usesCtx: declaresCtx(pipe.root),
			waits: hasWait(pipe.root),
			undos: hasUndo(pipe.root),
		});
		analyses.set(pipe, found);
	}
	return found;
}

const takesCtx = (fn: ((...args: never[]) => unknown) | undefined): boolean =>
	fn !== undefined && fn.length >= 2;

/** @internal True when the node is a wait or holds one (map templates included). */
export function hasWait(node: CompiledNode): boolean {
	return node.kind === "wait" || kindOf(node).children(node).some(hasWait);
}

/** @internal True when the node or a node below it has an undo (map templates included). */
export function hasUndo(node: CompiledNode): boolean {
	return (
		undoOf(node) !== undefined || kindOf(node).children(node).some(hasUndo)
	);
}

function declaresCtx(node: CompiledNode): boolean {
	const kind = kindOf(node);
	return (
		kind.functions(node).some(takesCtx) || kind.children(node).some(declaresCtx)
	);
}

/**
 * The node to run at the path of original: its replacement, if any. A replacement given for the path itself
 * wins over one given for its template ("items/~3/x" over "items/~/x").
 */
export function resolveNode(f: Frame, original: CompiledNode): CompiledNode {
	const replace = f.replace;
	if (replace === undefined) return original;
	const path = original.path;
	const found = replace.get(path) ?? replace.get(normalizePath(path));
	if (found === undefined) return original;
	return found.node.path === path ? found.node : found.at(original);
}
