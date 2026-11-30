/**
 * The pipe value and the basics every other type file builds on: clock, observer and events, codec, the
 * phantom keys that carry static information (pipeTypes, parentType), the context derived from a state, and
 * the Pipe interface itself. Layer: declare (types only; no value of this module exists at runtime).
 */
import type { Context, NodeStatus } from "../../domain/context";
import type { Description, Mode, NodeKind } from "../../domain/node";
import type { RunOptions } from "./options";
import type { Snapshot } from "./snapshot";
import type { PipeSpec } from "./spec";
import type { StateAt, StepsOf } from "./state";

// ---------- basics ----------

export interface Clock {
	now(): number;
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export type Observer = (event: PipeEvent) => void;

export type PipeEvent =
	| {
			type: "run:start";
			runId: string;
			pipe: string;
			mode: Mode;
			resumed: boolean;
			at: number;
			description?: Description;
	  }
	| {
			type: "run:end";
			runId: string;
			pipe: string;
			status: "ok" | "error" | "aborted";
			duration: number;
			error?: unknown;
			at: number;
	  }
	| {
			type: "node:start";
			runId: string;
			path: string;
			name: string;
			kind: NodeKind;
			attempt: number;
			at: number;
			input?: unknown;
	  }
	| {
			type: "node:retry";
			runId: string;
			path: string;
			attempt: number;
			delay: number;
			error: unknown;
			at: number;
	  }
	| {
			type: "node:choice";
			runId: string;
			path: string;
			choice: string;
			at: number;
	  }
	| {
			type: "node:end";
			runId: string;
			path: string;
			status: NodeStatus;
			attempt: number;
			duration: number;
			at: number;
			output?: unknown;
			error?: unknown;
	  };

/** Converts a step output to plain data for snapshots, and back. Build one with codec(encode, decode). */
export interface Codec<Out = unknown, Encoded = unknown> {
	encode(value: Out): Encoded;
	decode(data: Encoded): Out;
}

// ---------- phantom keys (types only; "declare" emits no code) ----------

/** Type-only key of the static information of a pipe. Never present at runtime. */
export declare const pipeTypes: unique symbol;
/** Type-only key that carries the Parent of a pipe inside its state type. */
export declare const parentType: unique symbol;

/** @internal */
export type WithParent<P> = { readonly [parentType]?: P };
/** @internal */
export type ParentOf<S> = S extends { readonly [parentType]?: infer P }
	? P
	: unknown;
/** @internal */
export type Ctx<S> = Context<ParentOf<S>>;

type Primitive = string | number | boolean | bigint | symbol | null | undefined;
/** What a step of a sync pipe may return: anything but a thenable. */
// biome-ignore lint/suspicious/noConfusingVoidType: a sync step may return void
export type SyncValue = Primitive | void | (object & { then?: never });
/** @internal */
export type Ret<M extends Mode> = M extends "sync" ? SyncValue : unknown;
/** @internal */
export type AllowedMode<M extends Mode> = M extends "sync" ? "sync" : Mode;

// ---------- the pipe value ----------

/** @internal Static information of a pipe. Functions make "in" and "needs" contravariant. */
export interface PipeTypes<E, O, P, M extends Mode, St> {
	in: (entry: E) => void;
	entry: E;
	out: O;
	needs: (parent: P) => void;
	mode: M;
	stages: St;
}

/** @internal */
export type Result<M extends Mode, O> = M extends "sync" ? O : Promise<O>;
/** @internal run(input, options) needs options.parent when the pipe declares a Parent. */
export type RunArgs<Self, Parent> = unknown extends Parent
	? [options?: RunOptions<Self>]
	: [options: RunOptions<Self> & { parent: Parent }];

export interface Pipe<
	Entry,
	Output,
	Parent = unknown,
	Stages = unknown,
	M extends Mode = Mode,
> {
	readonly [pipeTypes]: PipeTypes<Entry, Output, Parent, M, Stages>;
	readonly name: string;
	readonly mode: M;
	/** Runs the pipe; a sync pipe returns the output directly. */
	run(
		input: Entry,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, Output>;
	/** Starts at a top-level step with the state it would receive (for tests): no snapshot, version or codec. */
	runFrom<K extends StepsOf<Pipe<Entry, Output, Parent, Stages, M>>>(
		path: K,
		state: StateAt<Pipe<Entry, Output, Parent, Stages, M>, K>,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, Output>;
	/** Resumes a run from a snapshot (0.2). */
	resume(
		snapshot: Snapshot<Pipe<Entry, Output, Parent, Stages, M>>,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, Output>;
	/** Static tree of the pipe, without running anything. */
	describe(): Description;
	/** The JSON spec of the pipe (0.3); nodes that are not registered references are opaque. */
	toJSON(): PipeSpec;
}

// biome-ignore lint/suspicious/noExplicitAny: any pipe, whatever its types
export type AnyPipe = Pipe<any, any, any, any, Mode>;
/** A pipe with no static types: what fromJSON gives. State, entry and output are unknown. */
export type UntypedPipe<M extends Mode = Mode> = Pipe<
	unknown,
	unknown,
	unknown,
	unknown,
	M
>;
