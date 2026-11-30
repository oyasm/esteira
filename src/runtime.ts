/**
 * Late binding: pipe.ts cannot import the modules of the other parts, which install their implementations
 * here when imported (src/index.ts imports them all). A method whose implementation is missing throws.
 */
import type { CompiledNode, CompiledPipe } from "./domain/node";
import type {
	Observer,
	PipeEvent,
	PipeSpec,
	Registry,
	RunOptions,
	TrailEntry,
	UntypedPipe,
} from "./types";

/** The run options of any pipe, as the executors see them. */
// biome-ignore lint/suspicious/noExplicitAny: the executors run pipes of any type
export type AnyRunOptions = RunOptions<any>;

/** Emission of events: the executor passes raw values; the sink redacts and dispatches safely. */
export interface Sink {
	emit(
		event: PipeEvent,
		values?: { input?: unknown; output?: unknown },
		node?: CompiledNode,
	): void;
}

/** A point where a snapshot can be taken: after each named step completes, at any level. */
export interface Checkpoint {
	runId: string;
	pipe: CompiledPipe;
	input: unknown;
	/** Path of the node that just completed. */
	completed: string;
	/** Live map of every output that entered a state, undefined included; copy it before awaiting. */
	outputs: ReadonlyMap<string, unknown>;
	trail: readonly TrailEntry[];
}

/** Hooks of a run, built by prepare() and by the entry points of the other parts. */
export interface Internal {
	sink?: Sink;
	/** runFrom: start at a top-level path with a given state. */
	startAt?: { path: string; state: Record<string, unknown> };
	/** resume: decoded outputs by path; a node present here is skipped as "restored" (read by presence). */
	restored?: ReadonlyMap<string, unknown>;
	resumed?: boolean;
	/** resume: strategy path -> case (the selector is not called, node:choice is emitted); when path -> "then". */
	choices?: ReadonlyMap<string, string>;
	/** Called before node:start of every node but the root; awaited in async mode. */
	gate?: (node: CompiledNode, state: unknown) => void | Promise<void>;
	/** Snapshot point, awaited before the next node; returns the snapshot it built (kept for failureOf). */
	checkpoint?: (point: Checkpoint) => unknown | Promise<unknown>;
}

export type Execute = (
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
) => Promise<unknown>;
export type ExecuteSync = (
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
) => unknown;

export interface Runtime {
	/** Part 2, src/exec (async driver) */
	execute?: Execute;
	/** Part 2, src/exec (sync driver) */
	executeSync?: ExecuteSync;
	/** Part 3, src/events.ts */
	createSink?: (
		observers: readonly Observer[] | undefined,
		capture: AnyRunOptions["capture"],
		pipe?: CompiledPipe,
	) => Sink | undefined;
	/** Part 4, src/snapshot.ts */
	createCheckpoint?: (
		pipe: CompiledPipe,
		options: AnyRunOptions | undefined,
	) => Internal["checkpoint"] | undefined;
	/** Part 4, src/resume.ts */
	resume?: (
		pipe: CompiledPipe,
		snapshot: unknown,
		options: AnyRunOptions | undefined,
	) => unknown;
	/** Part 4, src/json.ts */
	toJSON?: (pipe: CompiledPipe) => PipeSpec;
	/** Part 4, src/json.ts */
	fromJSON?: (spec: unknown, registry: Registry) => UntypedPipe;
}

/** The installed implementations. Starts empty. */
export const runtime: Runtime = {};

/** Called by each owner module at import time: install({ execute }). Later calls override earlier ones. */
export function install(parts: Runtime): void {
	Object.assign(runtime, parts);
}

/** Returns the installed implementation, or throws an error naming the feature and the missing key. */
export function need<K extends keyof Runtime>(
	key: K,
	feature: string,
): NonNullable<Runtime[K]> {
	const found = runtime[key];
	if (found === undefined) {
		throw new Error(
			`esteira: ${feature} is not available: import from "esteira" so that every module installs itself (missing runtime.${key})`,
		);
	}
	return found as NonNullable<Runtime[K]>;
}

/**
 * Builds the Internal of a run: the sink (from createSink, when installed; observers without it throw) and
 * the checkpoint (from createCheckpoint, when installed; onSnapshot without it throws), plus extra fields.
 * Used by run and runFrom, and by resume (Part 4), so every entry point creates them the same way.
 */
export function prepare(
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
	extra?: Internal,
): Internal {
	const internal: Internal = {};
	const observers = options?.observers;
	if (runtime.createSink) {
		const sink = runtime.createSink(observers, options?.capture, pipe);
		if (sink) internal.sink = sink;
	} else if (observers && observers.length > 0) {
		need("createSink", "observers");
	}
	if (runtime.createCheckpoint) {
		const checkpoint = runtime.createCheckpoint(pipe, options);
		if (checkpoint) internal.checkpoint = checkpoint;
	} else if (options?.onSnapshot) {
		need("createCheckpoint", "onSnapshot");
	}
	return extra ? Object.assign(internal, extra) : internal;
}
