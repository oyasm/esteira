/**
 * The JSON spec of a pipe (0.3): paths and templates, node and stage specs, the registry of functions,
 * pipes, codecs and retry predicates that fromJSON resolves names against, and the issues validation
 * reports. Layer: declare (types only).
 */

import type { Context } from "../../domain/context";
import type { SpecIssue } from "../../domain/errors";
import type { Expr } from "../../domain/expr";
import type { Mode, NodeKind } from "../../domain/node";
import type { StandardSchema } from "../../domain/schema";
import type { AnyPipe, Codec } from "./core";

/** A path into the state: "$input", "$input.id", "$user.address.0", "$parent.tenant". */
export type SpecPath = `$${string}`;

/**
 * A JSON value whose strings that start with "$" are paths, resolved when the node runs. `{ $literal }` is a
 * value taken as it is; `{ $expr }` is an expression computed when the node runs, against the state at that
 * point, like a path (it never throws; undefined stays undefined). Both are the whole value of their key.
 * @example
 * const from: Template = {
 * 	label: { $expr: { coalesce: ["$input.label", "$next.label"] } },
 * 	current: { $expr: { eq: ["$input.makeCurrent", true] } },
 * };
 */
export type Template =
	| SpecPath
	| string
	| number
	| boolean
	| null
	| readonly Template[]
	| { readonly $literal: unknown }
	| { readonly $expr: Expr }
	| { readonly [key: string]: Template };

export interface SpecRetry {
	readonly times: number;
	/** ms; not allowed in "sync". */
	readonly delay?: number;
	/** Name in registry.retryWhen. */
	readonly when?: string;
	/**
	 * Polling: a path or an expression over `$output`, the output of the attempt; a falsy value fails the
	 * attempt, which is retried, and EsteiraError "unmet" once no attempt is left.
	 */
	readonly until?: SpecPath | Expr;
}

/** The object form of a timeout in a spec. */
export interface SpecTimeout {
	/** Integer ms > 0. */
	readonly ms: number;
	/** A retry after a timeout starts only once the timed-out attempt has settled. */
	readonly settle?: true;
}

/** Policy keys a "use", "pipe" or "value" node may carry (and a "when", for its run). */
export interface SpecPolicy {
	/** Not on "value". */
	readonly retry?: SpecRetry;
	/**
	 * Ms an attempt may take, or { ms, settle: true } (a retry then waits for the timed-out attempt to settle).
	 * Not on "value"; not allowed in "sync".
	 */
	readonly timeout?: number | SpecTimeout;
	readonly capture?: false;
	/** Name in registry.codecs. */
	readonly codec?: string;
	readonly snapshot?: false;
	/**
	 * Compensates the node when the run fails later (saga): { "use": name } calls the registered function with
	 * the output of the node and the ctx.
	 */
	readonly undo?: { readonly use: string };
	/**
	 * true: the outcome of the node, { ok: true, value } or { ok: false, error }, enters the state and the run
	 * goes on. Not on "value", not with "undo"; on a map it settles each item instead.
	 */
	readonly settle?: true;
}

type Not<K extends string> = { readonly [P in K]?: never };
type Kinds =
	| "use"
	| "pipe"
	| "strategy"
	| "when"
	| "value"
	| "map"
	| "wait"
	| "sleep"
	| "opaque";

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
	/** A path into the state, or an expression (see Expr) that gives the selector; it is read as a string. */
	readonly strategy: SpecPath | Expr;
	readonly cases: { readonly [key: string]: NodeSpec };
	readonly otherwise?: NodeSpec;
};
/**
 * { when, run }: runs run when the path is truthy; skipped, the step adds undefined.
 *
 * The policy of the run target can be written on the when, like in TypeScript
 * ({ "when": "$p", "run": node, "retry": {...} }), or inside run ({ "when": "$p", "run": { "use": "f", "retry": {...} } });
 * giving it on both is an issue, and it needs a use, pipe or value in run. toJSON always writes the policy inside run,
 * which is the canonical JSON form.
 */
export type WhenSpec = Not<Exclude<Kinds, "when">> & {
	/** A path into the state, or an expression (see Expr); truthy runs "run". */
	readonly when: SpecPath | Expr;
	/** The node run when the path is truthy; the policy of the when goes on it. */
	readonly run: NodeSpec;
} & SpecPolicy;
export type ValueSpec = Pick<
	SpecPolicy,
	"capture" | "codec" | "snapshot" | "undo"
> &
	Not<Exclude<Kinds, "value">> & {
		/** The node's output is the resolved template. */
		readonly value: Template;
	};
/**
 * { map, run }: runs run once per item of the list map gives, at paths "name/~0", "name/~1", ...; the output
 * is the list of results (of outcomes with settle). run reads the item as "$input" and the state around the
 * map as "$parent"; a "pipe" without "from" gets the item as entry.
 */
export type MapSpec = Pick<SpecPolicy, "retry" | "timeout" | "capture"> &
	Not<Exclude<Kinds, "map">> & {
		/** A path into the state, or an expression (see Expr), that gives the list. */
		readonly map: SpecPath | Expr;
		/** The node run for each item. */
		readonly run: NodeSpec;
		/** How many items run at once; 1 by default. Not allowed in "sync". */
		readonly concurrency?: number;
		/** Each item enters the list as { ok, value } or { ok: false, error }; a failure does not stop the others. */
		readonly settle?: true;
	};
/**
 * { wait: { data?, validate?, deadline? } }: suspends the run until resume gives a signal for its path or its
 * token; the output is the payload, passed through validate.
 */
export type WaitSpec = Not<Exclude<Kinds, "wait">> & {
	readonly wait: {
		/** What the host is told about the wait (the waits of a suspension), resolved like a value. */
		readonly data?: Template;
		/**
		 * Name in registry.functions (gets the payload of the signal and gives the output, or throws), or else in
		 * registry.schemas (a Standard Schema the payload goes through).
		 */
		readonly validate?: string;
		/** Ms after the suspension by which the host should act (data for the host; the run never sleeps). */
		readonly deadline?: number;
	};
};
/**
 * { sleep: { for: ms } } or { sleep: { until: path | Expr } }: a durable sleep. It suspends the run with the time
 * it wakes up (`until` in the waits, ms of the run clock); a resume from then on completes it, and its output is
 * the time it woke up. until reads the state, like a when, and must give ms or a Date.
 */
export type SleepSpec = Not<Exclude<Kinds, "sleep">> & {
	readonly sleep:
		| { readonly for: number; readonly until?: never }
		| { readonly until: SpecPath | Expr; readonly for?: never };
};
/** Produced by toJSON() only; fromJSON() rejects it. */
export type OpaqueSpec = Not<Exclude<Kinds, "opaque">> & {
	readonly opaque: NodeKind;
	readonly path: string;
	readonly reason: OpaqueReason;
};
/**
 * Why toJSON wrote a node as opaque: what in it has no JSON form (a TypeScript function, a selector, a codec...).
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
export type OpaqueReason =
	| "function"
	| "selector"
	| "predicate"
	| "from"
	| "codec"
	| "retry.when"
	| "retry.delay"
	| "retry.until"
	| "capture"
	| "map"
	| "wait"
	| "sleep.until"
	| "undo";

/**
 * A node in JSON, one shape per kind of node.
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
export type NodeSpec =
	| UseSpec
	| PipeRefSpec
	| StrategySpec
	| WhenSpec
	| ValueSpec
	| MapSpec
	| WaitSpec
	| SleepSpec
	| OpaqueSpec;

export interface ParallelSpec {
	readonly parallel: { readonly [key: string]: NodeSpec };
	/** Not allowed in "sync". */
	readonly concurrency?: number;
	/** Every branch enters the state as { ok, value } or { ok: false, error }; a failure does not cancel the others. */
	readonly settle?: true;
	/** The branches each branch waits for, by name; a branch sees their outputs (and their ancestors') as $paths. */
	readonly needs?: { readonly [branch: string]: readonly string[] };
}
/** One key (the step name) with its node, or a parallel group. */
export type StageSpec = { readonly [key: string]: NodeSpec } | ParallelSpec;

export interface InlinePipeSpec {
	readonly name: string;
	/** Default: the mode of the enclosing pipe. */
	readonly mode?: Mode;
	readonly stages: readonly StageSpec[];
}
/** A pipe written as JSON: what pipe.toJSON() gives and fromJSON(spec, registry) reads. */
export interface PipeSpec {
	/**
	 * "esteira-spec/1": the format of the spec. toJSON() writes it; fromJSON() and validateSpec accept a spec
	 * without it (written before 1.0) and refuse any other value. Only on the root spec.
	 */
	readonly format?: "esteira-spec/1";
	/** Name of the pipe. */
	readonly name: string;
	/** Default "async"; toJSON() always writes it. */
	readonly mode?: Mode;
	/**
	 * Manual version of the pipe, stored in snapshots in place of the structural hash (as in
	 * pipe(name, { version })); toJSON() writes it when the pipe has one. Only on the root spec.
	 */
	readonly version?: string;
	/**
	 * Name in registry.schemas: the Standard Schema of the input of a run, as in pipe(name, { input }). Only on
	 * the root spec.
	 */
	readonly input?: string;
	/** Name in registry.schemas: the Standard Schema of the output of a run, as pipe(name, { output }). Only on the root spec. */
	readonly output?: string;
	/** The stages, in order: one key (the step name) with its node, or a parallel group. */
	readonly stages: readonly StageSpec[];
}

/** A function in a registry: receives the state (or the value of from) and the context. */
// biome-ignore lint/suspicious/noExplicitAny: registered functions are untyped by design
export type RegisteredFunction = (value: any, ctx: Context<unknown>) => unknown;

/** What the names in a JSON spec refer to: fromJSON(spec, registry) and validateSpec resolve them here. */
export interface Registry {
	/** Functions for "use" nodes, by name. */
	readonly functions?: { readonly [name: string]: RegisteredFunction };
	/** Pipes for "pipe" nodes, by name. */
	readonly pipes?: { readonly [name: string]: AnyPipe };
	/** Codecs for the "codec" policy key, by name. */
	// biome-ignore lint/suspicious/noExplicitAny: registered codecs are untyped by design
	readonly codecs?: { readonly [name: string]: Codec<any, any> };
	/** Retry conditions for "retry": { "when": name }, by name. */
	readonly retryWhen?: { readonly [name: string]: (error: unknown) => boolean };
	/**
	 * Standard Schemas (zod, valibot, arktype, ...) for the "input" and "output" of the root spec and for
	 * "wait": { "validate": name }, by name.
	 */
	readonly schemas?: { readonly [name: string]: StandardSchema };
}

/** One problem found in a JSON spec (declared with the errors, which carry it). */
export type { SpecIssue };
