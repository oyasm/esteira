/**
 * Public and internal types of Esteira. Types only: no value of this module exists at runtime.
 *
 * The declaration surface is variadic, `pipe<Entry, Output, Parent>(name)(stage1, ..., stage12)`, with nodes
 * written as object literals. It relies on two rules that must not be removed (see docs/plans/prova-tipos):
 * - A1: while the type of an earlier stage is still its provisional constraint, the state it adds is `any`
 *   (`Added`). Without it, overload resolution rejects non-lambda values in later stages and inference collapses.
 * - A2: the validation intersected into each parameter is split in two distributive conditionals (`Check`),
 *   each with one non-trivial branch. A single conditional with two branches makes the stage fall back to its
 *   constraint.
 * These types are sensitive: change them in small steps and run the type tests and tests/type-perf each time.
 */
import type { Description } from "./compile";

export type { Description } from "./compile";

// ---------- basics ----------

export type Mode = "async" | "sync";
export type NodeKind = "pipe" | "step" | "parallel" | "strategy" | "when";
export type NodeStatus =
	| "pending"
	| "running"
	| "ok"
	| "error"
	| "aborted"
	| "timeout"
	| "skipped"
	| "restored";

export interface TrailEntry {
	path: string;
	status: NodeStatus;
	duration: number;
	attempts: number;
	choice?: string;
}

export interface Context<Parent> {
	signal: AbortSignal;
	attempt: number;
	path: string;
	runId: string;
	/** Name of the innermost pipe running the node. */
	pipe: string;
	/** State of the pipe that mounts this one (the third generic of pipe()). */
	parent: Parent;
	/** Nodes already finished in this run, in order. */
	trail: readonly TrailEntry[];
}

export type Redact = (
	value: unknown,
	info: { path: string; side: "input" | "output" },
) => unknown;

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

export interface RetryOptions {
	/** Extra attempts: the total is times + 1. */
	times: number;
	delay?: number | ((attempt: number) => number);
	when?: (error: unknown) => boolean;
}

/** Policy of a step, as the compiled tree carries it (a codec is unfolded into encode and decode). */
export interface StepOptions<Out = unknown, Encoded = unknown> {
	retry?: RetryOptions;
	timeout?: number;
	capture?: false | Redact;
	encode?: (value: Out) => Encoded;
	decode?: (data: Encoded) => Out;
	snapshot?: false;
}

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

/** @internal A pipe accepted directly as a node: its entry accepts the whole state, its parent too. */
export type PipeSlot<S, M extends Mode> = {
	readonly [pipeTypes]: {
		in: (entry: S) => void;
		needs: (parent: S) => void;
		mode: AllowedMode<M>;
	};
};
/** @internal A pipe mounted with { pipe, from }: from gives the entry, the parent must accept the state. */
export type PipeAny<S, M extends Mode> = {
	readonly [pipeTypes]: {
		in: (entry: never) => void;
		needs: (parent: S) => void;
		mode: AllowedMode<M>;
	};
};

// ---------- node shapes (object literals) ----------

/** @internal */
export type Fn<S, M extends Mode> = (state: S, ctx: Ctx<S>) => Ret<M>;
/** @internal */
export type Mount<S, M extends Mode> = {
	pipe: PipeAny<S, M>;
	from?: (state: S, ctx: Ctx<S>) => unknown;
};
/** @internal */
export type Target<S, M extends Mode> = Fn<S, M> | PipeSlot<S, M> | Mount<S, M>;
/** @internal */
export type Retry<M extends Mode> = {
	times: number;
	delay?: M extends "sync" ? never : number | ((attempt: number) => number);
	when?: (error: unknown) => boolean;
};
/** @internal { run, ...policy }. encode/decode written inline need annotated parameters, or codec(...). */
export type Run<S, M extends Mode> = {
	run: Target<S, M>;
	retry?: Retry<M>;
	timeout?: M extends "sync" ? never : number;
	encode?: (value: never) => unknown;
	decode?: (data: never) => unknown;
	// biome-ignore lint/suspicious/noExplicitAny: checked against the output of run in CheckNode
	codec?: Codec<any, any>;
	snapshot?: false;
	capture?: false | Redact;
};
/** @internal */
export type When<S, M extends Mode> = {
	when: (state: S, ctx: Ctx<S>) => boolean;
	then: Target<S, M> | Run<S, M>;
};
/** @internal */
export type Strategy<S, M extends Mode> = {
	strategy: (state: S, ctx: Ctx<S>) => string;
	cases: { readonly [k: string]: Case<S, M> };
	otherwise?: Case<S, M>;
};
/** @internal */
export type Case<S, M extends Mode> = Target<S, M> | Run<S, M> | When<S, M>;
/** @internal Anything that can be the value of a step key in a pipe whose state is S. */
export type NodeV<S, M extends Mode> =
	| Target<S, M>
	| Run<S, M>
	| When<S, M>
	| Strategy<S, M>;

type Forbidden = "/" | ":" | "+" | "(" | ")";
/** @internal Keys already in the state (including "input"), "parallel" and malformed keys must be never. */
export type Guard<S> = {
	readonly [K in keyof S as string extends K ? never : K]?: never;
} & {
	readonly [k: `${string}${Forbidden}${string}`]: never;
	readonly [k: `$${string}`]: never;
	readonly [k: `~${string}`]: never;
	readonly ""?: never;
	readonly parallel?: never;
};
/** @internal */
export type Keyed<S, M extends Mode> = {
	readonly [k: string]: NodeV<S, M>;
} & Guard<S>;
/** @internal */
export type ParallelStage<S, M extends Mode> = {
	parallel: { readonly [k: string]: NodeV<S, M> } & Guard<S>;
	concurrency?: M extends "sync" ? never : number;
};
/** A stage: a record with exactly one key (a named step), or { parallel: { ...branches }, concurrency? }. */
export type Stage<S, M extends Mode> = Keyed<S, M> | ParallelStage<S, M>;

// ---------- outputs ----------

/** @internal The value a node adds to the state under its key. */
export type OutOf<V> = V extends { readonly [pipeTypes]: { out: infer O } }
	? O
	: V extends (...a: never[]) => infer R
		? Awaited<R>
		: V extends { strategy: unknown; cases: infer C }
			?
					| OutOf<C[keyof C]>
					| (V extends { otherwise: infer W } ? OutOf<W> : never)
			: V extends { when: unknown; then: infer T }
				? OutOf<T> | undefined
				: V extends { run: infer T }
					? OutOf<T>
					: V extends { pipe: infer Pp }
						? OutOf<Pp>
						: never;

// biome-ignore lint/suspicious/noExplicitAny: rule A1, the provisional state of a stage not yet inferred
type Loose = any;
/** @internal Keys and outputs a stage adds to the state; `any` while the stage is still its constraint (A1). */
export type Added<R> = R extends { parallel: infer B }
	? string extends keyof B
		? Loose
		: { [K in keyof B]: OutOf<B[K]> }
	: string extends keyof R
		? Loose
		: { [K in keyof R]: OutOf<R[K]> };

// ---------- validation (intersected into each parameter; unknown when ok) ----------

type CodecErr<O> = { "esteira: the codec does not match the step output": O };
type CodecCheck<V, O> = (V extends { encode: (v: infer A) => infer W }
	? [O] extends [A]
		? V extends { decode: (x: never) => infer D }
			? [D] extends [O]
				? unknown
				: { decode: (data: W) => O }
			: { decode: (data: W) => O }
		: { encode: (value: O) => unknown }
	: unknown) &
	(V extends { codec: Codec<infer A, unknown> }
		? [O] extends [A]
			? [A] extends [O]
				? unknown
				: { codec: CodecErr<O> }
			: { codec: CodecErr<O> }
		: unknown);
/** @internal The form of a step output in a snapshot. */
export type EncOf<V> = V extends { encode: (v: never) => infer W }
	? W
	: V extends { codec: Codec<unknown, infer W> }
		? W
		: OutOf<V>;
type IsUnion<T, U = T> = T extends unknown
	? [U] extends [T]
		? false
		: true
	: never;
type CheckNode<V, S> = V extends {
	strategy: (...a: never[]) => infer K;
	cases: infer C;
}
	? (string extends K
			? V extends { otherwise: unknown }
				? unknown
				: { "esteira: a strategy over string needs otherwise": never }
			: [Exclude<K, keyof C>] extends [never]
				? unknown
				: {
						cases: {
							[X in Exclude<K, keyof C> & string]: "esteira: missing case";
						};
					}) & {
			cases: { [X in keyof C]: CheckNode<C[X], S> };
		}
	: V extends { when: unknown; then: infer T }
		? { then: CheckNode<T, S> }
		: V extends { run: infer T }
			? { run: CheckNode<T, S> } & CodecCheck<V, OutOf<T>>
			: V extends {
						pipe: { readonly [pipeTypes]: { entry: infer E } };
						from: (...a: never[]) => infer X;
					}
				? [X] extends [E]
					? unknown
					: { from: (state: S) => E }
				: V extends { pipe: { readonly [pipeTypes]: { entry: infer E } } }
					? [S] extends [E]
						? unknown
						: { from: (state: S) => E }
					: unknown;
type Many = {
	"esteira: a stage needs exactly one key; use { parallel: {...} } for several": never;
};
type Empty = { "esteira: a stage needs exactly one key": never };
type OutErr<O> = {
	"esteira: the last stage does not return the declared Output": O;
};
type OutOk<X, O> = unknown extends O
	? unknown
	: [X] extends [O]
		? unknown
		: OutErr<O>;
type ParCheck<R, S, O> = R extends { parallel: infer B }
	? {
			parallel: { [J in keyof B]: CheckNode<B[J], S> } & OutOk<
				{ [J in keyof B]: OutOf<B[J]> },
				O
			>;
		}
	: never;
type KeyedCheck<R, S, O> = ([keyof R] extends [never]
	? Empty
	: true extends IsUnion<keyof R>
		? Many
		: unknown) & {
	[K in keyof R]: CheckNode<R[K], S> & OutOk<OutOf<R[K]>, O>;
};
// Rule A2: two distributive conditionals on R, each with one non-trivial branch and the other `unknown`.
type ParPart<R, S, O> = R extends { parallel: unknown }
	? ParCheck<R, S, O>
	: unknown;
type KeyedPart<R, S, O> = R extends { parallel: unknown }
	? unknown
	: KeyedCheck<R, S, O>;
/** @internal Validation of a stage; O is the declared Output on the last stage, unknown elsewhere. */
export type Check<R, S, O> = ParPart<R, S, O> & KeyedPart<R, S, O>;

// ---------- declarator ----------

/** @internal The state of the first stage. */
export type S0<E, P> = { input: E } & WithParent<P>;

/** The call that receives the stages of a pipe: from 1 to 12; above that, nest pipes. */
export interface Declarator<E, O, P, M extends Mode> {
	<const R1 extends Stage<S0<E, P>, M>>(
		r1: R1 & Check<R1, S0<E, P>, O>,
	): Pipe<E, O, P, [R1], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, O>,
	): Pipe<E, O, P, [R1, R2], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, O>,
	): Pipe<E, O, P, [R1, R2, R3], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, O>,
	): Pipe<E, O, P, [R1, R2, R3, R4], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, O>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
		const R10 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				unknown
			>,
		r10: R10 &
			Check<
				R10,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
		const R10 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M
		>,
		const R11 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9> &
				Added<R10>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				unknown
			>,
		r10: R10 &
			Check<
				R10,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9>,
				unknown
			>,
		r11: R11 &
			Check<
				R11,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9> &
					Added<R10>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
		const R10 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M
		>,
		const R11 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9> &
				Added<R10>,
			M
		>,
		const R12 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9> &
				Added<R10> &
				Added<R11>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				unknown
			>,
		r10: R10 &
			Check<
				R10,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9>,
				unknown
			>,
		r11: R11 &
			Check<
				R11,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9> &
					Added<R10>,
				unknown
			>,
		r12: R12 &
			Check<
				R12,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9> &
					Added<R10> &
					Added<R11>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11, R12], M>;
}

export interface PipeFactory {
	/** Declares an async pipe: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). */
	<E, O = unknown, P = unknown>(name: string): Declarator<E, O, P, "async">;
	/** Declares a sync pipe: run returns the output directly; no timeout, retry delay nor concurrency. */
	sync<E, O = unknown, P = unknown>(name: string): Declarator<E, O, P, "sync">;
	/** Builds a pipe from a JSON spec and a registry of functions (0.3). It has no static types. */
	fromJSON(
		spec: PipeSpec & { readonly mode: "sync" },
		registry: Registry,
	): UntypedPipe<"sync">;
	fromJSON(
		spec: PipeSpec & { readonly mode?: "async" },
		registry: Registry,
	): UntypedPipe<"async">;
	fromJSON(spec: PipeSpec, registry: Registry): UntypedPipe<Mode>;
}

// ---------- which steps exist and which ran, by type ----------

type StagesOf<Pp> = Pp extends { readonly [pipeTypes]: { stages: infer St } }
	? St
	: never;
type StateFrom<St, Acc> = St extends readonly [infer H, ...infer T]
	? StateFrom<T, Acc & Added<H>>
	: Acc;
type StageKeys<R> = R extends { parallel: infer B } ? keyof B : keyof R;
/** Union of the step names of the top level of a pipe (parallel branches included). */
export type StepsOf<Pp> =
	StagesOf<Pp> extends infer St extends readonly unknown[]
		? StageKeys<St[number]> & string
		: never;
type AtWalk<St, K, Acc> = St extends readonly [infer H, ...infer T]
	? K extends StageKeys<H>
		? Acc
		: AtWalk<T, K, Acc & Added<H>>
	: never;
/** The state a top-level step receives. */
export type StateAt<Pp, K extends StepsOf<Pp>> = Pp extends {
	readonly [pipeTypes]: { entry: infer E; stages: infer St };
}
	? AtWalk<St, K, { input: E }>
	: never;
/** The state after the last stage: input plus every step. */
export type StateOf<Pp> = Pp extends {
	readonly [pipeTypes]: { entry: infer E; stages: infer St };
}
	? StateFrom<St, { input: E }>
	: never;

type Deeper = [unknown, unknown, unknown, unknown];
type NodePaths<
	V,
	Base extends string,
	D extends unknown[],
> = D["length"] extends Deeper["length"]
	? `${Base}${"/" | ":"}${string}`
	: V extends { readonly [pipeTypes]: { stages: infer St } }
		? StagePaths<St, `${Base}/`, [...D, unknown]>
		: V extends (...a: never[]) => unknown
			? never
			: V extends { strategy: unknown; cases: infer C }
				?
						| {
								[X in keyof C & string]:
									| `${Base}:${X}`
									| NodePaths<C[X], `${Base}:${X}`, [...D, unknown]>;
						  }[keyof C & string]
						| (V extends { otherwise: infer W }
								?
										| `${Base}:otherwise`
										| NodePaths<W, `${Base}:otherwise`, [...D, unknown]>
								: never)
				: V extends { when: unknown; then: infer T }
					? NodePaths<T, Base, D>
					: V extends { run: infer T }
						? NodePaths<T, Base, D>
						: V extends { pipe: infer Pp }
							? NodePaths<Pp, Base, D>
							: never;
type KeyPaths<R, Prefix extends string, D extends unknown[]> = {
	[X in keyof R & string]:
		| `${Prefix}${X}`
		| NodePaths<R[X], `${Prefix}${X}`, D>;
}[keyof R & string];
type StagePaths<
	St,
	Prefix extends string,
	D extends unknown[],
> = St extends readonly [infer H, ...infer T]
	?
			| (H extends { parallel: infer B }
					? `${Prefix}(${string})` | KeyPaths<B, Prefix, D>
					: KeyPaths<H, Prefix, D>)
			| StagePaths<T, Prefix, D>
	: never;
/** Union of the paths of a pipe, nested ones included (deeper than 4 levels, a pattern); string when unknown. */
export type PathsOf<Pp> =
	StagesOf<Pp> extends infer St extends readonly unknown[]
		? StagePaths<St, "", []>
		: string;

// ---------- snapshots (0.2) ----------

type StoredEncoded<R> = {
	[K in keyof R as R[K] extends { snapshot: false } ? never : K]: EncOf<R[K]>;
};
type Encoded<R> = R extends { parallel: infer B }
	? StoredEncoded<B>
	: StoredEncoded<R>;
/** @internal Outputs below the top level, by path. */
export type NestedState = {
	readonly [path: `${string}/${string}`]: unknown;
	readonly [path: `${string}:${string}`]: unknown;
};
type SnapWalk<St, Acc> = St extends readonly [infer H, ...infer T]
	?
			| { at: StageKeys<H> & string; state: Acc & NestedState }
			| SnapWalk<T, Acc & Encoded<H>>
	: { at: null; state: Acc & NestedState };
/**
 * A snapshot of a run, discriminated by `at` (the top-level stage to resume from, or null when finished).
 * Values are in their encoded form; steps with snapshot: false are left out.
 */
export type Snapshot<Pp> = Pp extends {
	readonly [pipeTypes]: { entry: infer E; stages: infer St };
}
	? {
			pipe: string;
			version: string;
			runId: string;
			input: E;
			trail: readonly TrailEntry[];
		} & SnapWalk<St, unknown>
	: never;

/** The runtime form of every Snapshot<P>: plain data. */
export interface SnapshotData {
	readonly pipe: string;
	readonly version: string;
	readonly runId: string;
	readonly input: unknown;
	readonly at: string | null;
	readonly state: { readonly [path: string]: unknown };
	readonly trail: readonly TrailEntry[];
}

// ---------- run options ----------

type ModeOfPipe<Pp> = Pp extends { readonly [pipeTypes]: { mode: infer M } }
	? M
	: Mode;
type ParentOfPipe<Pp> = Pp extends {
	readonly [pipeTypes]: { needs: (parent: infer P) => void };
}
	? P
	: unknown;

/** What replace accepts for a path: a function or any node value. */
// biome-ignore lint/suspicious/noExplicitAny: a replacement reads whatever state the replaced node reads
export type Replacement = ((state: any, ctx: Context<any>) => unknown) | object;

export interface RunOptions<P> {
	observers?: readonly Observer[];
	signal?: AbortSignal;
	/** State of the mounting pipe, required when the pipe declares a Parent. */
	parent?: ParentOfPipe<P>;
	/** Events carry inputs and outputs only with capture, after redact. */
	capture?: true | { redact?: Redact };
	/** Replaces nodes by path (for tests). */
	replace?: { readonly [K in PathsOf<P>]?: Replacement };
	clock?: Clock;
	runId?: string;
	/** Called after each completed step and awaited before the next one (0.2); sync in a sync pipe. */
	onSnapshot?: (
		snapshot: Snapshot<P>,
	) => ModeOfPipe<P> extends "sync" ? SyncValue : unknown;
}

// ---------- JSON spec and registry (0.3; body from part 4, section 3.3) ----------

/** A path into the state: "$input", "$input.id", "$user.address.0", "$parent.tenant". */
export type SpecPath = `$${string}`;

/** A JSON value whose strings that start with "$" are paths, resolved when the node runs. */
export type Template =
	| SpecPath
	| string
	| number
	| boolean
	| null
	| readonly Template[]
	| { readonly $literal: unknown }
	| { readonly [key: string]: Template };

export interface SpecRetry {
	readonly times: number;
	/** ms; not allowed in "sync". */
	readonly delay?: number;
	/** Name in registry.retryWhen. */
	readonly when?: string;
}

/** Policy keys a "use", "pipe" or "value" node may carry. */
export interface SpecPolicy {
	/** Not on "value". */
	readonly retry?: SpecRetry;
	/** Not on "value"; not allowed in "sync". */
	readonly timeout?: number;
	readonly capture?: false;
	/** Name in registry.codecs. */
	readonly codec?: string;
	readonly snapshot?: false;
}

type Not<K extends string> = { readonly [P in K]?: never };
type Kinds = "use" | "pipe" | "strategy" | "when" | "value" | "opaque";

export type UseSpec = SpecPolicy &
	Not<Exclude<Kinds, "use">> & {
		/** Name in registry.functions. */
		readonly use: string;
		/** When present, the function gets the resolved value instead of the state. */
		readonly from?: Template;
	};
export type PipeRefSpec = SpecPolicy &
	Not<Exclude<Kinds, "pipe">> & {
		/** Name in registry.pipes, or an inline pipe. */
		readonly pipe: string | InlinePipeSpec;
		/** Entry of the mounted pipe; default: the whole state. */
		readonly from?: Template;
	};
export type StrategySpec = Not<Exclude<Kinds, "strategy">> & {
	readonly strategy: SpecPath;
	readonly cases: { readonly [key: string]: NodeSpec };
	readonly otherwise?: NodeSpec;
};
export type WhenSpec = Not<Exclude<Kinds, "when">> & {
	/** Truthy runs "then". */
	readonly when: SpecPath;
	readonly then: NodeSpec;
};
export type ValueSpec = Pick<SpecPolicy, "capture" | "codec" | "snapshot"> &
	Not<Exclude<Kinds, "value">> & {
		/** The node's output is the resolved template. */
		readonly value: Template;
	};
/** Produced by toJSON() only; fromJSON() rejects it. */
export type OpaqueSpec = Not<Exclude<Kinds, "opaque">> & {
	readonly opaque: NodeKind;
	readonly path: string;
	readonly reason: OpaqueReason;
};
export type OpaqueReason =
	| "function"
	| "selector"
	| "predicate"
	| "from"
	| "codec"
	| "retry.when"
	| "retry.delay"
	| "capture";

export type NodeSpec =
	| UseSpec
	| PipeRefSpec
	| StrategySpec
	| WhenSpec
	| ValueSpec
	| OpaqueSpec;

export interface ParallelSpec {
	readonly parallel: { readonly [key: string]: NodeSpec };
	/** Not allowed in "sync". */
	readonly concurrency?: number;
}
/** One key (the step name) with its node, or a parallel group. */
export type StageSpec = { readonly [key: string]: NodeSpec } | ParallelSpec;

export interface InlinePipeSpec {
	readonly name: string;
	/** Default: the mode of the enclosing pipe. */
	readonly mode?: Mode;
	readonly stages: readonly StageSpec[];
}
export interface PipeSpec {
	readonly name: string;
	/** Default "async"; toJSON() always writes it. */
	readonly mode?: Mode;
	readonly stages: readonly StageSpec[];
}

// biome-ignore lint/suspicious/noExplicitAny: registered functions are untyped by design
export type RegisteredFunction = (value: any, ctx: Context<unknown>) => unknown;

export interface Registry {
	readonly functions?: { readonly [name: string]: RegisteredFunction };
	readonly pipes?: { readonly [name: string]: AnyPipe };
	// biome-ignore lint/suspicious/noExplicitAny: registered codecs are untyped by design
	readonly codecs?: { readonly [name: string]: Codec<any, any> };
	readonly retryWhen?: { readonly [name: string]: (error: unknown) => boolean };
}

export interface SpecIssue {
	readonly code:
		| "invalid_shape"
		| "invalid_name"
		| "reserved_name"
		| "duplicate_key"
		| "unknown_function"
		| "unknown_pipe"
		| "unknown_codec"
		| "unknown_retry_when"
		| "invalid_path"
		| "unknown_path"
		| "invalid_policy"
		| "mode_mismatch"
		| "opaque_node"
		| "invalid_registry";
	/** JSON Pointer (RFC 6901) into the spec: "/stages/3/payment/cases/card/use". */
	readonly pointer: string;
	/** Esteira path of the node, when there is one: "payment:card". */
	readonly path?: string;
	readonly message: string;
}
