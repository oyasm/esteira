/**
 * The state of one run, shared by the async and the sync executors: the frame (hooks, clock, trail,
 * outputs), cancellation scopes, contexts, event emission, failure marking and replace.
 * Nothing here is built when nobody asked for it: without a sink, gate, checkpoint, restore, replace
 * and functions that declare ctx, a run takes the fast path and creates no object per node.
 */
import { systemClock } from "./clock";
import { type CompiledNode, type CompiledPipe, compileNode } from "./compile";
import {
	type FailurePhase,
	failureOf,
	markFailure,
	StepTimeout,
} from "./errors";
import type { AnyRunOptions, Checkpoint, Internal, Sink } from "./runtime";
import type { Clock, Context, Mode, NodeStatus, TrailEntry } from "./types";

export type State = Record<string, unknown>;

/** A cancellation scope: the run, a parallel branch, a timed attempt or a retried attempt. */
export interface Scope {
	readonly signal: AbortSignal;
	readonly parent: Scope | undefined;
	/** Closed by a timeout or a failed sibling: nothing more from it is emitted, recorded or marked. */
	closed: boolean;
	/** Inside attempt 2 or later of a node: restored values and preset choices are ignored. */
	readonly noRestore: boolean;
}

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

export const NEVER_ABORTED: AbortSignal = new AbortController().signal;
export const EMPTY_TRAIL: readonly TrailEntry[] = Object.freeze([]);

/** Builds the frame of a run; validates replace (throws TypeError before anything runs). */
export function createFrame(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal: Internal | undefined,
	mode: Mode,
): Frame {
	const sink = internal?.sink;
	const gate = internal?.gate;
	const checkpoint = internal?.checkpoint;
	const restored = internal?.restored;
	const choices = internal?.choices;
	const replace = compileReplace(pipe, options.replace);
	const usesCtx =
		analyze(pipe).usesCtx ||
		(replace !== undefined &&
			[...replace.values()].some((node) => declaresCtx(node)));
	const recordTrail =
		sink !== undefined ||
		gate !== undefined ||
		checkpoint !== undefined ||
		usesCtx;
	const trail: TrailEntry[] | undefined = recordTrail ? [] : undefined;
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
		root: {
			signal: options.signal ?? NEVER_ABORTED,
			parent: undefined,
			closed: false,
			noRestore: false,
		},
		resumed: internal?.resumed === true,
		sink,
		gate,
		checkpoint,
		restored,
		choices,
		replace,
		trail,
		outputs: checkpoint ? new Map() : undefined,
		queue: undefined,
		lastSnapshot: undefined,
		fatal: new Set(),
		fast:
			!recordTrail &&
			restored === undefined &&
			choices === undefined &&
			replace === undefined,
		timed: recordTrail,
		active: trail ? new Map() : undefined,
		chosen: trail ? new Map() : undefined,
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
	if (
		takesCtx(node.fn) ||
		takesCtx(node.select) ||
		takesCtx(node.selector) ||
		takesCtx(node.predicate)
	)
		return true;
	if (node.target && declaresCtx(node.target)) return true;
	for (const child of node.stages ?? []) if (declaresCtx(child)) return true;
	for (const child of Object.values(node.cases ?? {}))
		if (declaresCtx(child)) return true;
	return node.otherwise !== undefined && declaresCtx(node.otherwise);
}

/** The node to run at the path of original: its replacement, if any. */
export function resolveNode(f: Frame, original: CompiledNode): CompiledNode {
	return f.replace?.get(original.path) ?? original;
}

export function childScope(
	parent: Scope,
	signal: AbortSignal,
	noRestore = parent.noRestore,
): Scope {
	return { signal, parent, closed: false, noRestore };
}

/** True when the scope or one of its ancestors was closed. */
export function isClosed(scope: Scope): boolean {
	for (let s: Scope | undefined = scope; s; s = s.parent)
		if (s.closed) return true;
	return false;
}

function isWithin(scope: Scope, ancestor: Scope): boolean {
	for (let s: Scope | undefined = scope; s; s = s.parent)
		if (s === ancestor) return true;
	return false;
}

/**
 * Closes a scope: its active nodes (and those of inner scopes) end "aborted", deepest first, and nothing
 * more from the scope is emitted, recorded or marked.
 */
export function closeScope(f: Frame, scope: Scope): void {
	if (scope.closed) return;
	scope.closed = true;
	if (!f.active) return;
	const ending: [object, Active][] = [];
	for (const entry of f.active)
		if (isWithin(entry[1].scope, scope)) ending.push(entry);
	const at = f.clock.now();
	for (let i = ending.length - 1; i >= 0; i--) {
		const [token, active] = ending[i] as [object, Active];
		f.active.delete(token);
		record(f, active.node, "aborted", active.attempt, at - active.start);
		f.sink?.emit(
			{
				type: "node:end",
				runId: f.runId,
				path: active.node.path,
				status: "aborted",
				attempt: active.attempt,
				duration: at - active.start,
				at,
			},
			undefined,
			active.node,
		);
	}
}

/** A fresh context for a call. */
export function newContext(
	f: Frame,
	node: CompiledNode,
	attempt: number,
	signal: AbortSignal,
	level: Level,
): Context<unknown> {
	return {
		signal,
		attempt,
		path: node.path,
		runId: f.runId,
		pipe: level.pipe,
		parent: level.parent,
		trail: f.trail ?? EMPTY_TRAIL,
	};
}

/**
 * The ctx of the fast path: one per level, rewritten before each call. Only given to functions that do
 * not declare the ctx parameter; it is valid during the call.
 */
export function levelContext(
	f: Frame,
	node: CompiledNode,
	signal: AbortSignal,
	level: Level,
): Context<unknown> {
	let ctx = level.ctx;
	if (!ctx) {
		ctx = {
			signal,
			attempt: 1,
			path: node.path,
			get runId() {
				return f.runId;
			},
			pipe: level.pipe,
			parent: level.parent,
			trail: f.trail ?? EMPTY_TRAIL,
		};
		level.ctx = ctx;
	}
	ctx.path = node.path;
	ctx.attempt = 1;
	ctx.signal = signal;
	return ctx;
}

function record(
	f: Frame,
	node: CompiledNode,
	status: NodeStatus,
	attempts: number,
	duration: number,
	choice?: string,
): void {
	if (!f.trail) return;
	const entry: TrailEntry = { path: node.path, status, duration, attempts };
	if (choice !== undefined) entry.choice = choice;
	f.trail.push(entry);
}

/** node:start of an attempt. Returns the token of the active node (only with a trail). */
export function emitStart(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	attempt: number,
	input: unknown,
): object | undefined {
	if (!f.active || isClosed(scope)) return undefined;
	const at = f.clock.now();
	const token = {};
	f.active.set(token, { node, scope, start: at, attempt });
	f.sink?.emit(
		{
			type: "node:start",
			runId: f.runId,
			path: node.path,
			name: node.name,
			kind: node.kind,
			attempt,
			at,
		},
		{ input },
		node,
	);
	return token;
}

/** Forgets an active node without ending it (a failed attempt that will be retried). */
export function dropActive(f: Frame, token: object | undefined): void {
	if (token) f.active?.delete(token);
}

/** The one node:end of a node, with its final attempt and the duration since its first attempt. */
export function emitEnd(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	token: object | undefined,
	status: NodeStatus,
	attempt: number,
	start: number,
	output?: unknown,
	error?: unknown,
): void {
	if (!f.active) return;
	if (token) f.active.delete(token);
	const choice = f.chosen?.get(node.path);
	if (choice !== undefined) f.chosen?.delete(node.path);
	if (isClosed(scope)) return;
	const at = f.clock.now();
	record(f, node, status, attempt, at - start, choice);
	if (!f.sink) return;
	const event: Extract<Parameters<Sink["emit"]>[0], { type: "node:end" }> = {
		type: "node:end",
		runId: f.runId,
		path: node.path,
		status,
		attempt,
		duration: at - start,
		at,
	};
	if (status === "error" || status === "timeout" || status === "aborted")
		event.error = error;
	f.sink.emit(event, status === "ok" ? { output } : undefined, node);
}

/** node:end "skipped" without node:start: an unchosen case or a branch that never started. */
export function emitSkipped(f: Frame, scope: Scope, node: CompiledNode): void {
	if (!f.active || isClosed(scope)) return;
	record(f, node, "skipped", 0, 0);
	f.sink?.emit(
		{
			type: "node:end",
			runId: f.runId,
			path: node.path,
			status: "skipped",
			attempt: 0,
			duration: 0,
			at: f.clock.now(),
		},
		undefined,
		node,
	);
}

/** node:end "restored" without node:start. */
export function emitRestored(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	output: unknown,
): void {
	if (!f.active || isClosed(scope)) return;
	record(f, node, "restored", 0, 0);
	f.sink?.emit(
		{
			type: "node:end",
			runId: f.runId,
			path: node.path,
			status: "restored",
			attempt: 0,
			duration: 0,
			at: f.clock.now(),
		},
		{ output },
		node,
	);
}

export function emitChoice(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	choice: string,
): void {
	if (!f.active || isClosed(scope)) return;
	f.chosen?.set(node.path, choice);
	f.sink?.emit(
		{
			type: "node:choice",
			runId: f.runId,
			path: node.path,
			choice,
			at: f.clock.now(),
		},
		undefined,
		node,
	);
}

export function emitRetry(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	attempt: number,
	delay: number,
	error: unknown,
): void {
	if (!f.sink || isClosed(scope)) return;
	f.sink.emit(
		{
			type: "node:retry",
			runId: f.runId,
			path: node.path,
			attempt,
			delay,
			error,
			at: f.clock.now(),
		},
		undefined,
		node,
	);
}

export function emitRunStart(f: Frame): void {
	f.sink?.emit({
		type: "run:start",
		runId: f.runId,
		pipe: f.pipe.name,
		mode: f.mode,
		resumed: f.resumed,
		at: f.clock.now(),
	});
}

export function emitRunEnd(
	f: Frame,
	status: "ok" | "error" | "aborted",
	start: number,
	error?: unknown,
): void {
	if (!f.sink) return;
	const at = f.clock.now();
	f.sink.emit(
		status === "ok"
			? {
					type: "run:end",
					runId: f.runId,
					pipe: f.pipe.name,
					status,
					duration: at - start,
					at,
				}
			: {
					type: "run:end",
					runId: f.runId,
					pipe: f.pipe.name,
					status,
					duration: at - start,
					error,
					at,
				},
	);
}

/** The status a node ends with when it fails with error. */
export function statusOf(
	error: unknown,
	node: CompiledNode,
	signal: AbortSignal,
): "error" | "aborted" | "timeout" {
	if (error instanceof StepTimeout && error.path === node.path)
		return "timeout";
	return signal.aborted ? "aborted" : "error";
}

/**
 * Marks where error started and returns it, for `throw fail(...)`. Nothing is marked from a closed scope
 * (a late failure of a cancelled branch must not overwrite the failure that cancelled it). An error that
 * is the reason of the aborted scope signal is marked with phase "abort".
 */
export function fail(
	f: Frame,
	error: unknown,
	node: CompiledNode,
	attempt: number,
	phase: FailurePhase,
	scope: Scope,
): unknown {
	if (!isClosed(scope)) {
		markFailure(error, {
			pipe: f.pipe.name,
			path: node.path,
			attempt,
			phase:
				phase !== "snapshot" &&
				scope.signal.aborted &&
				error === scope.signal.reason
					? "abort"
					: phase,
		});
	}
	return error;
}

/** Changes outputs after the pending checkpoint calls, so outputs never changes during one. */
export function updateOutputs(
	f: Frame,
	change: (outputs: Map<string, unknown>) => void,
): void {
	const outputs = f.outputs;
	if (!outputs) return;
	if (f.queue) f.queue = f.queue.then(() => change(outputs));
	else change(outputs);
}

/** Removes the outputs below a node (its nested steps and cases), when the node starts again. */
export function clearBelow(f: Frame, node: CompiledNode): void {
	if (!f.outputs) return;
	const nested = `${node.path}/`;
	const cases = `${node.path}:`;
	updateOutputs(f, (outputs) => {
		for (const path of [...outputs.keys()])
			if (path.startsWith(nested) || path.startsWith(cases))
				outputs.delete(path);
	});
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		((typeof value === "object" && value !== null) ||
			typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

let counter = 0;

/** A run id: crypto.randomUUID() when available, else time, counter and random digits. */
export function newRunId(): string {
	const uuid = globalThis.crypto?.randomUUID;
	if (typeof uuid === "function") return uuid.call(globalThis.crypto);
	counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
	return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Index of the top-level stage where runFrom starts (a parallel branch starts its whole group). */
export function startIndex(pipe: CompiledPipe, path: string): number {
	const stages = pipe.root.stages ?? [];
	for (let i = 0; i < stages.length; i++) {
		const stage = stages[i] as CompiledNode;
		if (
			stage.kind === "parallel"
				? stage.stages?.some((branch) => branch.path === path)
				: stage.path === path
		)
			return i;
	}
	throw new RangeError(
		`esteira: "${path}" is not a top-level step of pipe "${pipe.name}"`,
	);
}

/** The state a run starts with: { input }, or a copy of the state given to runFrom. */
export function initialState(
	f: Frame,
	input: unknown,
	internal: Internal | undefined,
): { state: State; from: number } {
	const startAt = internal?.startAt;
	if (!startAt) return { state: { input }, from: 0 };
	const from = startIndex(f.pipe, startAt.path);
	const state: State = { ...startAt.state };
	if (f.outputs) {
		for (const key of Object.keys(state))
			if (key !== "input") f.outputs.set(key, state[key]);
	}
	return { state, from };
}

/** The case a strategy runs for key: an own case, else otherwise, else undefined. */
export function chooseCase(
	node: CompiledNode,
	key: string,
): CompiledNode | undefined {
	const cases = node.cases ?? {};
	return Object.hasOwn(cases, key) ? cases[key] : node.otherwise;
}

/** node:end "skipped" for every case but the chosen one, in declaration order, otherwise last. */
export function skipUnchosen(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	chosen: CompiledNode,
): void {
	if (!f.active) return;
	for (const other of Object.values(node.cases ?? {}))
		if (other !== chosen) emitSkipped(f, scope, other);
	if (node.otherwise && node.otherwise !== chosen)
		emitSkipped(f, scope, node.otherwise);
}

/** A restored node (resume): read by presence in internal.restored. */
export function isRestored(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): boolean {
	return (
		f.restored !== undefined && !scope.noRestore && f.restored.has(node.path)
	);
}

/** Ends a restored node and returns its value, which enters the state and the outputs. */
export function restoreNode(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): unknown {
	const value = f.restored?.get(node.path);
	emitRestored(f, scope, node, value);
	updateOutputs(f, (outputs) => outputs.set(node.path, value));
	return value;
}

/** A when whose path is in internal.choices runs its target without calling the predicate. */
export function presetWhen(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): boolean {
	return !scope.noRestore && f.choices?.has(node.path) === true;
}

/** The strategy case kept by resume, if any. */
export function presetCase(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): string | undefined {
	return scope.noRestore ? undefined : f.choices?.get(node.path);
}

/** The checkpoint point after node completed with out; also records out in the outputs. */
export function checkpointPoint(
	f: Frame,
	node: CompiledNode,
	out: unknown,
): Checkpoint {
	const outputs = f.outputs as Map<string, unknown>;
	outputs.set(node.path, out);
	return {
		runId: f.runId,
		pipe: f.pipe,
		input: f.input,
		completed: node.path,
		outputs,
		trail: f.trail ?? EMPTY_TRAIL,
	};
}

/** Puts the last snapshot in failureOf(error).snapshot (0.2). */
export function attachSnapshot(f: Frame, error: unknown): void {
	if (!f.checkpoint || f.lastSnapshot === undefined) return;
	const info = failureOf(error);
	if (info) markFailure(error, { ...info, snapshot: f.lastSnapshot });
}

export const noop = (): void => {};
