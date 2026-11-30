/**
 * What a stage of a pipe may contain: the node shapes written as object literals (function, pipe accepted
 * directly, mount, { run, ...policy }, when, strategy, parallel), the key guard, and the value each node adds
 * to the state (`OutOf`) or stores in a snapshot (`EncOf`). Rule A1 (`Added`) lives in declare.ts, next to
 * the overloads that thread it. Layer: declare (types only).
 */
import type { Mode, Redact } from "../../domain/node";
import type { AllowedMode, Codec, Ctx, pipeTypes, Ret } from "./core";

// ---------- node shapes (object literals) ----------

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

/** @internal The form of a step output in a snapshot. */
export type EncOf<V> = V extends { encode: (v: never) => infer W }
	? W
	: V extends { codec: Codec<unknown, infer W> }
		? W
		: OutOf<V>;
