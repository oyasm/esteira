/**
 * What a stage of a pipe may contain: the node shapes written as object literals (function, pipe accepted
 * directly, mount, { run, ...policy }, { when, run, ...policy }, strategy,
 * parallel), the key guard, and the value each node adds to the state (`OutOf`) or stores in a snapshot
 * (`EncOf`). Rule A1 (`Added`) lives in declare.ts, next to
 * the overloads that thread it. Layer: declare (types only).
 */
import type { Mode, Redact } from "../../domain/node";
import type { StandardSchema } from "../../domain/schema";
import type {
	AllowedMode,
	Codec,
	Ctx,
	pipeTypes,
	Ret,
	WithParent,
} from "./core";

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
	/**
	 * Compensates the mounted pipe when the run fails after it completed (saga): called with its output, the
	 * state and a ctx (see Run.undo). Annotate the output or pass a declared function.
	 */
	undo?: (output: never, state: S, ctx: Ctx<S>) => Ret<M>;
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
	/**
	 * Polling: an output for which it returns false fails the attempt, which is retried like an error (with
	 * `delay`; `when` does not filter it). When no attempt is left the node fails with EsteiraError "unmet".
	 * Annotate its parameter with the output of the node; the declaration checks it.
	 * @example { run: (s) => jobStatus(s.job.id), retry: { times: 30, delay: 2_000, until: (st: Status) => st.done } }
	 */
	until?: (output: never) => unknown;
};
/** The retry of a map as a whole: a Retry without until (polling goes on the run of each item). */
export type MapRetry<M extends Mode> = {
	/** Extra attempts after the first failure: the total is times + 1. */
	times: number;
	/** Wait between attempts, in ms or `(attempt) => ms` (async only; a sync pipe rejects it). */
	delay?: M extends "sync" ? never : number | ((attempt: number) => number);
	/** Retries only the errors for which it returns true; the others fail at once. */
	when?: (error: unknown) => boolean;
	/** Not on a map: put `retry.until` on the run of each item. */
	until?: never;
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
	/** Not allowed here: { map, run } is a map node. */
	map?: never;
	/**
	 * Retries after a failure: `times` extra attempts (the total is times + 1), `delay` in ms or
	 * `(attempt) => ms` between them (async only), `when(error)` to retry only some errors, and
	 * `until(output)` to retry until the output satisfies it (polling).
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
	/**
	 * Compensates the step when the run fails after it completed (saga): called with the step output, the state
	 * and a ctx, in reverse order of completion, before the run rejects with the original error. Annotate the
	 * output (`(c: Charge) => refund(c)`) or pass a declared function: it is checked against the output of run.
	 * A completion that arrives late (a member still running when the run failed, or a retry attempt that finishes
	 * after its timeout) is compensated too, once it lands. A retried step is compensated before the next attempt.
	 * A member that ignores abort and never finishes holds the failure: the run cannot reject before it settles, so
	 * honor ctx.signal in long steps. Synchronous in a sync pipe. RunOptions.compensate: false turns it off;
	 * pipe.cancel(snapshot) calls it too.
	 * @example { charge: { run: chargeCard, undo: (c: Charge, s) => refund(c.id, s.input.reason) } }
	 */
	undo?: (output: never, state: S, ctx: Ctx<S>) => Ret<M>;
	/**
	 * true: the node never fails the run. Its outcome enters the state, `{ ok: true, value }` or
	 * `{ ok: false, error }`, and the next stages run (collect errors and decide later). The node still ends
	 * "error" in the trail and the events. An abort, a suspension and an error of a checkpoint are not outcomes.
	 * Not with `undo`.
	 * @example { enrich: { run: fetchExtra, settle: true } }
	 */
	settle?: true;
};
/**
 * { when, run, ...policy }: a { run, ...policy } that runs only when `when` returns true; skipped, the
 * step adds undefined. The policy applies to run, as in { run, ...policy }.
 */
export type When<S, M extends Mode> = {
	/** Runs `run` when it returns true; otherwise the step ends "skipped" and its output is undefined. */
	when: (state: S, ctx: Ctx<S>) => boolean;
	/** Not allowed here: { map, run } is a map node. */
	map?: never;
	/** The function or the pipe run when `when` returns true; the policy keys apply to it. */
	run: Target<S, M>;
	/**
	 * Retries after a failure: `times` extra attempts (the total is times + 1), `delay` in ms or
	 * `(attempt) => ms` between them (async only), `when(error)` to retry only some errors, and
	 * `until(output)` to retry until the output satisfies it (polling).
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
	/**
	 * Compensates the step when the run fails after it completed (saga): called with the step output, the state
	 * and a ctx, in reverse order of completion, before the run rejects with the original error. Annotate the
	 * output (`(c: Charge) => refund(c)`) or pass a declared function: it is checked against the output of run.
	 * A completion that arrives late (a member still running when the run failed, or a retry attempt that finishes
	 * after its timeout) is compensated too, once it lands. A retried step is compensated before the next attempt.
	 * A member that ignores abort and never finishes holds the failure: the run cannot reject before it settles, so
	 * honor ctx.signal in long steps. Synchronous in a sync pipe. RunOptions.compensate: false turns it off;
	 * pipe.cancel(snapshot) calls it too.
	 * @example { charge: { run: chargeCard, undo: (c: Charge, s) => refund(c.id, s.input.reason) } }
	 */
	undo?: (output: never, state: S, ctx: Ctx<S>) => Ret<M>;
	/**
	 * true: the node never fails the run. Its outcome enters the state, `{ ok: true, value }` or
	 * `{ ok: false, error }`, and the next stages run (collect errors and decide later). The node still ends
	 * "error" in the trail and the events. An abort, a suspension and an error of a checkpoint are not outcomes.
	 * Not with `undo`.
	 * @example { enrich: { run: fetchExtra, settle: true } }
	 */
	settle?: true;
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
export type Case<S, M extends Mode> = Target<S, M> | Run<S, M> | When<S, M>;
// ---------- map ----------

/** The state run sees for each item of a map: { input: item }; ctx.parent is the state around the map. */
export type ItemState<S, I = unknown> = { input: I } & WithParent<S>;
/**
 * What a map runs for each item: a function of { input: item }, written with its parameter annotated
 * (`(s: { input: Order }) => ...`), or a pipe whose entry accepts the item. `Function` (no call signature)
 * keeps the run lambdas of the other nodes contextually typed; CheckNode checks the function against the item.
 */
export type ItemTarget<S, M extends Mode> =
	// biome-ignore lint/complexity/noBannedTypes: see above; checked against the item in CheckNode
	Function | PipeAny<S, M>;
/** { run, ...policy } as the run of a map: the policy applies to each item. See Run for the keys. */
export type ItemRun<S, M extends Mode> = {
	/** The function or the pipe run for each item. */
	run: ItemTarget<S, M>;
	/** Retries an item after a failure (see Run.retry). */
	retry?: Retry<M>;
	/** Ms an attempt of an item may take, or { ms, settle: true } (async only; see Run.timeout). */
	timeout?: M extends "sync" ? never : number | Timeout;
	/** The form of an item output in snapshots (see Run.encode). */
	encode?: (value: never) => unknown;
	/** The item output back from its encoded form (see Run.decode). */
	decode?: (data: never) => unknown;
	/** encode and decode paired by codec(encode, decode). */
	// biome-ignore lint/suspicious/noExplicitAny: checked against the output of run in CheckNode
	codec?: Codec<any, any>;
	/** false keeps the item outputs out of snapshots: they run again when the run resumes. */
	snapshot?: false;
	/** false or a redact function for the events of each item (see Run.capture). */
	capture?: false | Redact;
	/**
	 * Compensates each item that completed when the run fails later (see Run.undo): called with the item output,
	 * the item state ({ input: item }) and a ctx whose index is the item's. An item completing late is compensated
	 * once it lands (see Step.undo); honor ctx.signal so a stuck item does not hold the failure. Annotate its parameters, as those of
	 * the run of an item: `undo: (paid: Receipt, s: { input: Order }) => refund(paid)`.
	 */
	undo?: (output: never, state: never, ctx: Ctx<ItemState<S>>) => Ret<M>;
};
/**
 * { map, run, concurrency?, settle?, retry?, timeout?, capture? }: runs run once per item of the list map
 * gives, in order (concurrency 1 by default). The step adds the list of results (R[]), or of outcomes with
 * settle. Each item runs at path "step/~i" with the state { input: item }; ctx.parent is the state around
 * the map and ctx.index the index of the item. The item type is not inferred in an inline run: annotate it,
 * `run: (s: { input: Order }) => ...` (a pipe or a declared function is checked against the item).
 */
export type MapItems<S, M extends Mode> = {
	/**
	 * Gives the list from the state (sync in a sync pipe). On resume it is called again: a list of another
	 * length than the one the snapshot saw is EsteiraError "snapshot-mismatch" with reason "items".
	 * @example { items: { map: (s) => s.orders, run: (s: { input: Order }) => charge(s.input) } }
	 */
	map: (
		state: S,
		ctx: Ctx<S>,
	) => M extends "sync"
		? readonly unknown[]
		: readonly unknown[] | PromiseLike<readonly unknown[]>;
	/** What runs for each item: a function of { input: item }, a pipe that takes the item, or { run, ...policy }. */
	run: ItemTarget<S, M> | ItemRun<S, M>;
	/** How many items run at once (async only); 1 by default, so items run in order. */
	concurrency?: M extends "sync" ? never : number;
	/**
	 * true: every item runs to its end and the list holds `{ ok: true, value }` or `{ ok: false, error }`;
	 * a failure no longer cancels the other items. Without it, the first failure cancels the running items
	 * and fails the map with the original error.
	 */
	settle?: true;
	/**
	 * Retries the whole map (its list and every item) after a failure (see Run.retry). It takes no `until`:
	 * to poll, put `retry.until` on the `run` of each item.
	 */
	retry?: MapRetry<M>;
	/** Ms the whole map may take, or { ms, settle: true } (async only; see Run.timeout). */
	timeout?: M extends "sync" ? never : number | Timeout;
	/** false or a redact function for the events of the map (see Run.capture). */
	capture?: false | Redact;
};

// ---------- wait ----------

/**
 * { wait: { data?, validate?, deadline? } }: suspends the run until a signal arrives. Without one the node
 * ends "suspended": what does not depend on it (sibling branches, other map items) runs to its end, then
 * run() rejects with EsteiraError "suspended" and start() gives { status: "suspended", snapshot, waits }.
 * pipe.resume(snapshot, { signals: { [path or token]: payload } }) answers it: the payload, through validate,
 * is the step output (unknown without validate). A payload validate refuses refuses the signal: resume
 * rejects with that error before any step runs, and the snapshot stays valid to signal again.
 * @example { approval: { wait: { data: (s) => ({ amount: s.order.total }), validate: (raw) => parseDecision(raw), deadline: 86_400_000 } } }
 */
export type Wait<S, M extends Mode> = {
	/** The wait: what the host is told, how the payload is checked, and by when the host should act. */
	wait: {
		/**
		 * What the host is told about the wait (in the waits of the suspension and in snapshot.suspended): plain
		 * data, such as what to approve. Called once, when the wait suspends.
		 */
		data?: (state: S, ctx: Ctx<S>) => Ret<M>;
		/**
		 * Checks the payload of the signal and gives the step output, whose type is the type of the step. Called
		 * by resume before any step runs, once per signal. Throwing (or rejecting) refuses the signal: resume
		 * rejects with that same error (failureOf(error): the path of the wait, phase "signal") without running
		 * nor compensating anything, and the snapshot is still valid (the run still waits; engine.signal writes
		 * nothing). When several waits get signals, one refused payload refuses them all. Without it the payload
		 * is the output, as unknown. A Standard Schema (zod, valibot, arktype, ...) works too: what it gives back
		 * is the output, and a payload it refuses is EsteiraError "invalid-value" (at "signal", with its issues).
		 */
		validate?: ((raw: unknown) => unknown) | StandardSchema;
		/**
		 * Ms after the suspension by which the host should act; the waits carry it as a time of the run clock
		 * (suspension time + deadline). Only data for the host: the run never sleeps.
		 */
		deadline?: number;
	};
};

// ---------- sleep ----------

/**
 * { sleep: { for: ms } } or { sleep: { until: (s) => time } }: a durable sleep. It always suspends (like a
 * wait), with the time it wakes up in the waits (`until`, ms of the run clock). A resume from that time on
 * completes it without a signal, and its output is the time it woke up; a resume before suspends again with the
 * same token; a signal for its path wakes it early. Nothing sleeps in the process: the host (or the durable
 * engine, with its scheduler) resumes the run.
 * @example { cooldown: { sleep: { for: 3 * 86_400_000 } } }
 */
export type Sleep<S, M extends Mode> = {
	/** How long, or until when. */
	sleep:
		| {
				/** Ms from the suspension. */
				for: number;
				until?: never;
		  }
		| {
				/** The time it wakes up, from the state: ms of the run clock, or a Date. */
				until: (state: S, ctx: Ctx<S>) => Ret<M>;
				for?: never;
		  };
};

/** Anything that can be the value of a step key in a pipe whose state is S. */
export type NodeV<S, M extends Mode> =
	| Target<S, M>
	| Run<S, M>
	| When<S, M>
	| Strategy<S, M>
	| MapItems<S, M>
	| Wait<S, M>
	| Sleep<S, M>;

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
/**
 * The record of a named step. G is the state whose keys Guard refuses; the declarator passes unknown (malformed
 * keys only) and refuses repeated keys in Check, which is cheaper and keeps the declaration of Chain linear.
 */
export type Keyed<S, M extends Mode, G = S> = {
	readonly [k: string]: NodeV<S, M>;
} & Guard<G>;
/**
 * A branch function with an annotated state, for a branch with `needs`: its state holds the outputs of sibling
 * branches, which the constraint of the stage cannot name. `never` parameters accept any annotation, and Check
 * verifies it (the state before the group plus the outputs of the branches it needs). Two signatures, one generic,
 * on purpose: TypeScript takes no contextual signature from such a type, so an unannotated branch is still typed
 * by Fn (a single `(state: never) => ...` member would leave its parameter implicitly any). Ret keeps an async
 * branch out of a sync pipe.
 */
export type Annotated<M extends Mode> = {
	(state: never, ctx: never): Ret<M>;
	<_Free>(state: never, ctx: never): Ret<M>;
};
/** { parallel: { ...branches }, concurrency?, settle?, needs? }: steps that run at the same time and all add to the state. */
export type ParallelStage<S, M extends Mode, G = S> = {
	/**
	 * The branches, by step name; each sees the state before the group (plus the outputs of what it `needs`).
	 * The first branch to fail fails the group and aborts the others. In a sync pipe the branches run one after
	 * the other.
	 */
	parallel: { readonly [k: string]: NodeV<S, M> | Annotated<M> } & Guard<G>;
	/** How many branches may run at once (async only); all of them by default. */
	concurrency?: M extends "sync" ? never : number;
	/**
	 * true: every branch runs to its end and enters the state as `{ ok: true, value }` or
	 * `{ ok: false, error }`; a failure no longer cancels the siblings and the group ends "ok" (the failed
	 * branch still ends "error" in the trail and the events). Snapshots store a failure as
	 * `{ ok: false, error: { name, message } }`; `resume(snapshot, { rerun: [path] })` runs a branch again.
	 * @example { parallel: { a: fetchA, b: fetchB }, settle: true } // s.a: { ok: true; value: A } | { ok: false; error: unknown }
	 */
	settle?: true;
	/**
	 * The branches each branch waits for, by name: a branch starts once all of them ended "ok", and its state is
	 * the state before the group plus the outputs of its ancestors (what it needs, transitively), their outcomes
	 * with settle. Names must be other branches of the group, without cycles. The output of a sibling is not
	 * inferred inside the same literal: a function branch with needs annotates its state, and the annotation is
	 * checked against what the branch gets. With settle, a branch whose ancestor failed does not run and enters the
	 * state as `{ ok: false, error }` (EsteiraError "dependency"). The group adds one key per branch, as without it.
	 * @example { parallel: { build, lint, test: (s: { input: Repo; build: Build }) => runTests(s.build) }, needs: { test: ["build"] } }
	 */
	needs?: { readonly [branch: string]: readonly string[] };
};

/** The outcome of a branch of a group with settle (or of an item of a map with settle). */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
/** A stage: a record with exactly one key (a named step), or { parallel: { ...branches }, concurrency? }. */
export type Stage<S, M extends Mode, G = S> =
	| Keyed<S, M, G>
	| ParallelStage<S, M, G>;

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
			: V extends { map: unknown; run: infer T }
				? V extends { settle: true }
					? Settled<OutOf<T>>[]
					: OutOf<T>[]
				: V extends { run: infer T }
					? V extends { settle: true }
						? Settled<OutOf<T> | Skipped<V>>
						: OutOf<T> | Skipped<V>
					: V extends { pipe: infer Pp }
						? OutOf<Pp>
						: V extends {
									wait: { validate: { "~standard": { types?: infer T } } };
								}
							? SchemaOutput<T>
							: V extends { wait: { validate: (raw: never) => infer P } }
								? Awaited<P>
								: V extends { wait: unknown }
									? unknown
									: V extends { sleep: unknown }
										? number
										: never;

/** The output a Standard Schema declares, or unknown. */
type SchemaOutput<T> = T extends { readonly output: infer P } ? P : unknown;

/** undefined for a { when, run } node, which adds undefined when it is skipped. */
type Skipped<V> = V extends { when: unknown } ? undefined : never;

/** The form of a step output in a snapshot. */
export type EncOf<V> = V extends { encode: (v: never) => infer W }
	? W | Skipped<V>
	: V extends { codec: Codec<unknown, infer W> }
		? W | Skipped<V>
		: OutOf<V>;
