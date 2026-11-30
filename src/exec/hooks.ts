/**
 * Types of the hooks of a run (Internal, Sink, Checkpoint) and of the use cases the composition root hands
 * to the pipes. Types only: no value of this module exists at runtime. Layer: exec.
 */
import type { CompiledNode, CompiledPipe } from "../domain/node";
import type { SnapshotData, SuspendedWait } from "../domain/snapshot";
import type { Observer, PipeEvent, RunOptions, TrailEntry } from "../types";
import type { Done } from "./compensate";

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

/** The end of a suspended run: what its snapshot is built from, with the waits that have no signal. */
export interface SuspendPoint {
	runId: string;
	input: unknown;
	/** Every output that entered a state, as at a checkpoint. */
	outputs: ReadonlyMap<string, unknown>;
	trail: readonly TrailEntry[];
	/** The waits without their signal, by path, in the order they suspended. */
	suspended: ReadonlyMap<string, SuspendedWait>;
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
	/** resume: the payload of each signal, by the path of the wait it answers (tokens already resolved). */
	signals?: ReadonlyMap<string, unknown>;
	/** resume: the waits the snapshot stopped at, by path; one still without a signal suspends with the same token. */
	waiting?: ReadonlyMap<string, SuspendedWait>;
	/**
	 * resume: the completed nodes of the snapshot that have an undo, in the order they completed, so that a
	 * resumed run that fails compensates them too.
	 */
	compensations?: readonly Done[];
	/** Called before node:start of every node but the root; awaited in async mode. */
	gate?: (node: CompiledNode, state: unknown) => void | Promise<void>;
	/** Snapshot point, awaited before the next node; returns the snapshot it built (kept for failureOf). */
	checkpoint?: (point: Checkpoint) => unknown | Promise<unknown>;
	/**
	 * Builds the snapshot of a suspended run (and hands it to onSnapshot): set for pipes that have a wait.
	 * The checkpoint is set for them too, so that outputs are recorded even without onSnapshot.
	 */
	suspend?: (point: SuspendPoint) => SnapshotData | Promise<SnapshotData>;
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

export type CreateSuspend = (
	pipe: CompiledPipe,
	options: AnyRunOptions | undefined,
) => Internal["suspend"] | undefined;
