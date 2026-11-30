/**
 * What a stage of a pipe may contain: the node shapes written as object literals (function, pipe accepted
 * directly, mount, { run, ...policy }, { when, run, ...policy } and the deprecated { when, then }, strategy,
 * parallel), the key guard, and the value each node adds to the state (`OutOf`) or stores in a snapshot
 * (`EncOf`). Rule A1 (`Added`) lives in declare.ts, next to
 * the overloads that thread it. Layer: declare (types only).
 */
import type { Mode, Redact } from "../../domain/node";
import type { AllowedMode, Codec, Ctx, pipeTypes, Ret } from "./core";

// ---------- node shapes (object literals) ----------

/** A pipe accepted directly as a node: its entry accepts the whole state, its parent too. */
export type PipeSlot<S, M extends Mode> = {
	readonly [pipeTypes]: {
		in: (entry: S) => void;
		needs: (parent: S) => void;
		mode: AllowedMode<M>;
	};
};
/** A pipe mounted with { pipe, from }: from gives the entry, the parent must accept the state. */
export type PipeAny<S, M extends Mode> = {
	readonly [pipeTypes]: {
		in: (entry: never) => void;
		needs: (parent: S) => void;
		mode: AllowedMode<M>;
	};
};

/** A step function: receives the state so far and the context, returns the step output. */
export type Fn<S, M extends Mode> = (state: S, ctx: Ctx<S>) => Ret<M>;
/** { pipe, from }: a nested pipe whose entry is computed from the state. */
export type Mount<S, M extends Mode> = {
	/** The nested pipe to run at this node; its steps get paths below this one ("node/step"). */
	pipe: PipeAny<S, M>;
	/** Computes the entry of the nested pipe from the state; without it the whole state is the entry. */
	from?: (state: S, ctx: Ctx<S>) => unknown;
};
/** What a node runs: a function, a pipe given directly, or a mounted pipe { pipe, from }. */
export type Target<S, M extends Mode> = Fn<S, M> | PipeSlot<S, M> | Mount<S, M>;
/** The retry policy of a node. */
export type Retry<M extends Mode> = {
	/** Extra attempts after the first failure: the total is times + 1. */
	times: number;
	/** Wait between attempts, in ms or `(attempt) => ms` (async only; a sync pipe rejects it). */
	delay?: M extends "sync" ? never : number | ((attempt: number) => number);
	/** Retries only the errors for which it returns true; the others fail at once. */
	when?: (error: unknown) => boolean;
};
/** The object form of a timeout: { ms, settle? }. */
export type Timeout = {
	/** Ms an attempt may take. */
	ms: number;
	/**
	 * true: when the attempt times out, the retry (if any) starts only after the aborted function settles
	 * (resolves or rejects), so two attempts never overlap. The attempt still fails with EsteiraError "timeout"
	 * at once, and without a retry the run rejects at once, as without settle.
	 */
	settle?: true;
};
/**
 * { run, ...policy }: a step with a policy. encode/decode written inline need annotated parameters, or
 * codec(...). `when?: never` keeps a when whose predicate does not type-check from passing as a plain run.
 * Run and When are written flat on purpose: an intersection or a shared generic base costs instantiations
 * in every stage.
 */
export type Run<S, M extends Mode> = {
	/** The function or the pipe (given directly or as { pipe, from }) this node runs. */
	run: Target<S, M>;
	/** Not allowed here: { when, run } is a conditional node. */
	when?: never;
	/**
	 * Retries after a failure: `times` extra attempts (the total is times + 1), `delay` in ms or
	 * `(attempt) => ms` between them (async only), and `when(error)` to retry only some errors.
	 * @example { run: charge, retry: { times: 2, delay: (n) => n * 100, when: (e) => e instanceof NetworkError } }
	 */
	retry?: Retry<M>;
	/**
	 * Ms an attempt may take (async only), or { ms, settle: true }. When it runs out, ctx.signal is aborted
	 * and the attempt fails with EsteiraError "timeout"; a retry may follow. A sync pipe rejects it at
	 * declaration ("sync-timeout").
	 * @example { run: fetchQuote, timeout: { ms: 2000, settle: true }, retry: { times: 2 } }
	 */
	timeout?: M extends "sync" ? never : number | Timeout;
	/**
	 * The form of the output stored in snapshots (plain data). Annotate its parameter, or use `codec`.
	 * Needs `decode` to resume.
	 */
	encode?: (value: never) => unknown;
	/** Gives the output back from its encoded form when a run resumes from a snapshot. Pairs with `encode`. */
	decode?: (data: never) => unknown;
	/** `encode` and `decode` paired and typed by codec(encode, decode); use it instead of the two keys. */
	// biome-ignore lint/suspicious/noExplicitAny: checked against the output of run in CheckNode
	codec?: Codec<any, any>;
	/** false keeps the output out of snapshots: the node runs again when the run resumes. */
	snapshot?: false;
	/**
	 * false keeps the node's input and output out of events even when the run captures; a function
	 * `(value, { path, side }) => redacted` redacts them.
	 */
	capture?: false | Redact;
};
/**
 * { when, run, ...policy }: a { run, ...policy } that runs only when `when` returns true; skipped, the
 * step adds undefined. The policy applies to run, as in { run, ...policy }. Not a thenable, unlike the
 * deprecated { when, then }.
 */
export type When<S, M extends Mode> = {
	/** Runs `run` when it returns true; otherwise the step ends "skipped" and its output is undefined. */
	when: (state: S, ctx: Ctx<S>) => boolean;
	/** The function or the pipe run when `when` returns true; the policy keys apply to it. */
	run: Target<S, M>;
	/**
	 * Retries after a failure: `times` extra attempts (the total is times + 1), `delay` in ms or
	 * `(attempt) => ms` between them (async only), and `when(error)` to retry only some errors.
	 * @example { run: charge, retry: { times: 2, delay: (n) => n * 100, when: (e) => e instanceof NetworkError } }
	 */
	retry?: Retry<M>;
	/**
	 * Ms an attempt may take (async only), or { ms, settle: true }. When it runs out, ctx.signal is aborted
	 * and the attempt fails with EsteiraError "timeout"; a retry may follow. A sync pipe rejects it at
	 * declaration ("sync-timeout").
	 * @example { run: fetchQuote, timeout: { ms: 2000, settle: true }, retry: { times: 2 } }
	 */
	timeout?: M extends "sync" ? never : number | Timeout;
	/**
	 * The form of the output stored in snapshots (plain data). Annotate its parameter, or use `codec`.
	 * Needs `decode` to resume.
	 */
	encode?: (value: never) => unknown;
	/** Gives the output back from its encoded form when a run resumes from a snapshot. Pairs with `encode`. */
	decode?: (data: never) => unknown;
	/** `encode` and `decode` paired and typed by codec(encode, decode); use it instead of the two keys. */
	// biome-ignore lint/suspicious/noExplicitAny: checked against the output of run in CheckNode
	codec?: Codec<any, any>;
	/** false keeps the output out of snapshots: the node runs again when the run resumes. */
	snapshot?: false;
	/**
	 * false keeps the node's input and output out of events even when the run captures; a function
	 * `(value, { path, side }) => redacted` redacts them.
	 */
	capture?: false | Redact;
};
/**
 * @deprecated `{ when, then }` is a thenable: `await` and `Promise.resolve` call its `then`. Use
 * `{ when, run, ...policy }`.
 */
export type WhenThen<S, M extends Mode> = {
	/** Runs `then` when it returns true; otherwise the step is skipped and its output is undefined. */
	when: (state: S, ctx: Ctx<S>) => boolean;
	/**
	 * What runs when `when` returns true.
	 * @deprecated A node with a `then` key is a thenable (`await` calls it). Use `{ when, run, ...policy }`:
	 * `{ when, then: fn }` is `{ when, run: fn }` and `{ when, then: { run, retry } }` is `{ when, run, retry }`.
	 */
	then: Target<S, M> | Run<S, M>;
};
/** { strategy, cases, otherwise? }: runs one of several nodes, chosen by a key computed from the state. */
export type Strategy<S, M extends Mode> = {
	/**
	 * Returns the key of the case to run. A key with no case runs `otherwise`, or fails with
	 * EsteiraError "unmatched-case" when there is none.
	 */
	strategy: (state: S, ctx: Ctx<S>) => string;
	/** The nodes to choose from, by key; the chosen one runs at path "strategy:key". The others end "skipped". */
	cases: { readonly [k: string]: Case<S, M> };
	/** Runs when the key has no case (path "strategy:otherwise"). */
	otherwise?: Case<S, M>;
};
/** What a case of a strategy may be: a target, { run, ...policy } or a conditional node. */
export type Case<S, M extends Mode> =
	| Target<S, M>
	| Run<S, M>
	| When<S, M>
	| WhenThen<S, M>;
/** Anything that can be the value of a step key in a pipe whose state is S. */
export type NodeV<S, M extends Mode> =
	| Target<S, M>
	| Run<S, M>
	| When<S, M>
	| WhenThen<S, M>
	| Strategy<S, M>;

type Forbidden = "/" | ":" | "+" | "(" | ")";
/** Keys already in the state (including "input"), "parallel" and malformed keys must be never. */
export type Guard<S> = {
	readonly [K in keyof S as string extends K ? never : K]?: never;
} & {
	readonly [k: `${string}${Forbidden}${string}`]: never;
	readonly [k: `$${string}`]: never;
	readonly [k: `~${string}`]: never;
	readonly ""?: never;
	readonly parallel?: never;
};
export type Keyed<S, M extends Mode> = {
	readonly [k: string]: NodeV<S, M>;
} & Guard<S>;
/** { parallel: { ...branches }, concurrency? }: steps that run at the same time and all add to the state. */
export type ParallelStage<S, M extends Mode> = {
	/**
	 * The branches, by step name; each sees the state before the group. The first branch to fail fails the
	 * group and aborts the others. In a sync pipe the branches run one after the other.
	 */
	parallel: { readonly [k: string]: NodeV<S, M> } & Guard<S>;
	/** How many branches may run at once (async only); all of them by default. */
	concurrency?: M extends "sync" ? never : number;
};
/** A stage: a record with exactly one key (a named step), or { parallel: { ...branches }, concurrency? }. */
export type Stage<S, M extends Mode> = Keyed<S, M> | ParallelStage<S, M>;

// ---------- outputs ----------

/** The value a node adds to the state under its key. */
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
					? OutOf<T> | Skipped<V>
					: V extends { pipe: infer Pp }
						? OutOf<Pp>
						: never;

/** undefined for a { when, run } node, which adds undefined when it is skipped. */
type Skipped<V> = V extends { when: unknown } ? undefined : never;

/** The form of a step output in a snapshot. */
export type EncOf<V> = V extends { encode: (v: never) => infer W }
	? W | Skipped<V>
	: V extends { codec: Codec<unknown, infer W> }
		? W | Skipped<V>
		: OutOf<V>;
