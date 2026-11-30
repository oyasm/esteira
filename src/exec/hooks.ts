/**
 * Types of the hooks of a run (Internal, Sink, Checkpoint) and of the use cases the composition root hands
 * to the pipes. Types only: no value of this module exists at runtime. Layer: exec.
 */
import type { CompiledNode, CompiledPipe } from "../domain/node";
import type { Observer, PipeEvent, RunOptions, TrailEntry } from "../types";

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
	/** resume: map path -> length of the list the snapshot saw; a list of another length is a mismatch. */
	counts?: ReadonlyMap<string, number>;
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

/** Builds the Internal of a run (sink and checkpoint included) plus extra fields. */
export type Prepare = (
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
	extra?: Internal,
) => Internal;

export type CreateSink = (
	observers: readonly Observer[] | undefined,
	capture: AnyRunOptions["capture"],
	pipe?: CompiledPipe,
) => Sink | undefined;

export type CreateCheckpoint = (
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
) => Internal["checkpoint"] | undefined;
