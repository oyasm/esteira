/**
 * The frame of one run, shared by the async and the sync drivers: hooks, clock, trail, outputs and the
 * facts that decide the fast path. Layer: exec.
 * Nothing here is built when nobody asked for it: without a sink, gate, checkpoint, restore, replace and
 * functions that declare ctx, a run takes the fast path and creates no object per node.
 */
import { compileNode } from "../declare/compile";
import { kindOf } from "../domain/kinds";
import type { CompiledNode, CompiledPipe } from "../domain/node";
import type { Clock, Context, Mode, TrailEntry } from "../types";
import { systemClock } from "./clock";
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
	readonly restored: ReadonlyMap<string, unknown> | undefined;
	readonly choices: ReadonlyMap<string, string> | undefined;
	readonly replace: ReadonlyMap<string, CompiledNode> | undefined;
	/** Ended nodes, in order: with a sink, gate or checkpoint, or when a function declares ctx. */
	readonly trail: TrailEntry[] | undefined;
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
		restored: internal?.restored,
		choices: internal?.choices,
		replace,
		trail,
		outputs: internal?.checkpoint ? new Map() : undefined,
		queue: undefined,
		lastSnapshot: undefined,
		fatal: new Set(),
		fast:
			trail === undefined &&
			!resuming(internal) &&
			replace === undefined &&
			options.around === undefined,
		timed: trail !== undefined,
		active: trail ? new Map() : undefined,
		chosen: trail ? new Map() : undefined,
	};
}

/** The trail is recorded when somebody observes the run (sink, gate, checkpoint) or reads ctx.trail. */
function needsTrail(
	pipe: CompiledPipe,
	internal: Internal | undefined,
	replace: ReadonlyMap<string, CompiledNode> | undefined,
): boolean {
	return (
		internal?.sink !== undefined ||
		internal?.gate !== undefined ||
		internal?.checkpoint !== undefined ||
		usesCtx(pipe, replace)
	);
}

function usesCtx(
	pipe: CompiledPipe,
	replace: ReadonlyMap<string, CompiledNode> | undefined,
): boolean {
	if (analyze(pipe).usesCtx) return true;
	return replace !== undefined && [...replace.values()].some(declaresCtx);
}

/** Restored outputs or preset choices: a resume, which the fast path does not handle. */
function resuming(internal: Internal | undefined): boolean {
	return internal?.restored !== undefined || internal?.choices !== undefined;
}

function rootScope(signal: AbortSignal | undefined): Scope {
	return {
		signal: signal ?? NEVER_ABORTED,
		parent: undefined,
		closed: false,
		noRestore: false,
	};
}

function compileReplace(
	pipe: CompiledPipe,
	replace: AnyRunOptions["replace"],
): ReadonlyMap<string, CompiledNode> | undefined {
	if (replace === undefined || replace === null) return undefined;
	const out = new Map<string, CompiledNode>();
	for (const [path, value] of Object.entries(replace as object)) {
		if (value === undefined) continue;
		const original = pipe.byPath.get(path);
		if (original === undefined || path === "") {
			throw new TypeError(`esteira: unknown path in replace: "${path}"`);
		}
		out.set(
			path,
			compileNode(value, {
				name: original.name,
				path: original.path,
				mode: original.mode,
				pipe: pipe.name,
			}),
		);
	}
	return out.size > 0 ? out : undefined;
}

/** Static facts about a compiled pipe, computed once. */
export interface Analysis {
	/** Some function declares the ctx parameter, so ctx.trail must be recorded. */
	readonly usesCtx: boolean;
}

const analyses = new WeakMap<CompiledPipe, Analysis>();

/** Analyzes a compiled pipe once (cached). */
export function analyze(pipe: CompiledPipe): Analysis {
	let found = analyses.get(pipe);
	if (!found) {
		found = Object.freeze({ usesCtx: declaresCtx(pipe.root) });
		analyses.set(pipe, found);
	}
	return found;
}

const takesCtx = (fn: ((...args: never[]) => unknown) | undefined): boolean =>
	fn !== undefined && fn.length >= 2;

function declaresCtx(node: CompiledNode): boolean {
	const kind = kindOf(node);
	return (
		kind.functions(node).some(takesCtx) || kind.children(node).some(declaresCtx)
	);
}

/** The node to run at the path of original: its replacement, if any. */
export function resolveNode(f: Frame, original: CompiledNode): CompiledNode {
	return f.replace?.get(original.path) ?? original;
}
