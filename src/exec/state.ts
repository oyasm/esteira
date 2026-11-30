/**
 * The frame of one run, shared by the async and the sync drivers: hooks, clock, trail, outputs and the
 * facts that decide the fast path. Layer: exec.
 * Nothing here is built when nobody asked for it: without a sink, gate, checkpoint, restore, replace and
 * functions that declare ctx, a run takes the fast path and creates no object per node.
 */
import type { PipeFacts } from "../domain/facts";
import type { CompiledNode, CompiledPipe } from "../domain/node";
import type { SuspendedWait } from "../domain/snapshot";
import type { Clock, Context, Mode, TrailEntry } from "../types";
import { systemClock } from "./clock";
import type { Done } from "./compensate";
import type { AnyRunOptions, Internal, Sink } from "./hooks";
import { compensates, needsTrail, resuming } from "./plan";
import { compileReplace, type Replacing } from "./replace";
import { NEVER_ABORTED, type Scope } from "./scope";
import { newRunId } from "./util";

export { type Replacing, resolveNode } from "./replace";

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
	/** Errors that must not be retried (they came from the checkpoint): created by the first one. */
	fatal: Set<unknown> | undefined;
	/** The sequence loop may run plain function steps inline. */
	readonly fast: boolean;
	/** clock.now() is needed (sink or trail). */
	readonly timed: boolean;
	/** Started nodes not yet ended, by token, in start order: only with a trail. */
	readonly active: Map<object, Active> | undefined;
	/** Strategy path -> chosen key, until the strategy node ends: only with a trail. */
	readonly chosen: Map<string, string> | undefined;
}

/** Marks an error that must not be retried nor kept as the outcome of a settled branch. */
export function markFatal(f: Frame, error: unknown): void {
	f.fatal ??= new Set();
	f.fatal.add(error);
}

/** True for an error marked by markFatal. */
export function isFatal(f: Frame, error: unknown): boolean {
	return f.fatal?.has(error) === true;
}

export const EMPTY_TRAIL: readonly TrailEntry[] = Object.freeze([]);

/** Builds the frame of a run; validates replace (throws TypeError before anything runs). */
export function createFrame(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal: Internal | undefined,
	mode: Mode,
): Frame {
	return new RunFrame(pipe, input, options, internal, mode);
}

/**
 * The frame as a class so that the runId getter lives on the prototype: an object literal with a getter
 * allocates the getter (and the scope it closes over) on every run, which costs more than the rest of a
 * short run. Every field is assigned in the constructor, in one order, so all frames share one shape.
 */
class RunFrame implements Frame {
	readonly pipe: CompiledPipe;
	readonly mode: Mode;
	readonly input: unknown;
	readonly clock: Clock;
	readonly root: Scope;
	readonly resumed: boolean;
	readonly sink: Sink | undefined;
	readonly gate: Internal["gate"];
	readonly around: AnyRunOptions["around"];
	readonly noRetry: boolean;
	readonly checkpoint: Internal["checkpoint"];
	readonly suspend: Internal["suspend"];
	readonly restored: ReadonlyMap<string, unknown> | undefined;
	readonly choices: ReadonlyMap<string, string> | undefined;
	readonly counts: ReadonlyMap<string, number> | undefined;
	readonly signals: ReadonlyMap<string, unknown> | undefined;
	readonly waiting: ReadonlyMap<string, SuspendedWait> | undefined;
	suspended: Map<string, SuspendedWait> | undefined;
	readonly replace: ReadonlyMap<string, Replacing> | undefined;
	readonly trail: TrailEntry[] | undefined;
	readonly done: Map<string, Done> | undefined;
	readonly outputs: Map<string, unknown> | undefined;
	queue: Promise<void> | undefined;
	lastSnapshot: unknown;
	fatal: Set<unknown> | undefined;
	readonly fast: boolean;
	readonly timed: boolean;
	readonly active: Map<object, Active> | undefined;
	readonly chosen: Map<string, string> | undefined;
	#runId: string | undefined;

	constructor(
		pipe: CompiledPipe,
		input: unknown,
		options: AnyRunOptions,
		internal: Internal | undefined,
		mode: Mode,
	) {
		const replace = compileReplace(pipe, options.replace);
		const trail = needsTrail(pipe, internal, replace) ? [] : undefined;
		const done = compensates(pipe, options, replace)
			? new Map((internal?.compensations ?? []).map((d) => [d.path, d]))
			: undefined;
		this.pipe = pipe;
		this.mode = mode;
		this.input = input;
		this.clock = options.clock ?? systemClock;
		this.root = rootScope(options.signal);
		this.resumed = internal?.resumed === true;
		this.sink = internal?.sink;
		this.gate = internal?.gate;
		this.around = options.around;
		this.noRetry = options.retry === false;
		this.checkpoint = internal?.checkpoint;
		this.suspend = internal?.suspend;
		this.restored = internal?.restored;
		this.choices = internal?.choices;
		this.counts = internal?.counts;
		this.signals = internal?.signals;
		this.waiting = internal?.waiting;
		this.suspended = undefined;
		this.replace = replace;
		this.trail = trail;
		this.done = done;
		this.outputs = internal?.checkpoint ? new Map() : undefined;
		this.queue = undefined;
		this.lastSnapshot = undefined;
		this.fatal = undefined;
		this.fast = isFast(trail, internal, replace, options, done);
		this.timed = trail !== undefined;
		this.active = trail ? new Map() : undefined;
		this.chosen = trail ? new Map() : undefined;
		this.#runId = options.runId;
	}

	/** Created on first read: the fast path may never need it. */
	get runId(): string {
		this.#runId ??= newRunId();
		return this.#runId;
	}
}

/** The sequence loop may inline plain steps only when nothing observes, resumes, replaces or wraps the run. */
function isFast(
	trail: TrailEntry[] | undefined,
	internal: Internal | undefined,
	replace: ReadonlyMap<string, Replacing> | undefined,
	options: AnyRunOptions,
	done: Map<string, Done> | undefined,
): boolean {
	return (
		trail === undefined &&
		!resuming(internal) &&
		replace === undefined &&
		options.around === undefined &&
		done === undefined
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

/** The static facts of a compiled pipe, worked out when it was compiled. */
export type Analysis = PipeFacts;

/** The facts of a compiled pipe: a field read, so a run can consult them as often as it needs. */
export function analyze(pipe: CompiledPipe): Analysis {
	return pipe.facts;
}
