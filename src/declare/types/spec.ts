/**
 * The JSON spec of a pipe (0.3): paths and templates, node and stage specs, the registry of functions,
 * pipes, codecs and retry predicates that fromJSON resolves names against, and the issues validation
 * reports. Layer: declare (types only).
 */
import type { Context } from "../../domain/context";
import type { Mode, NodeKind } from "../../domain/node";
import type { AnyPipe, Codec } from "./core";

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
/** { when, run }: runs run when the path is truthy; skipped, the step adds undefined. */
export type WhenSpec = Not<Exclude<Kinds, "when">> & {
	/** Truthy runs "run". */
	readonly when: SpecPath;
} & (
		| {
				/** The node run when the path is truthy; its policy goes on it. */
				readonly run: NodeSpec;
				readonly then?: never;
		  }
		| {
				/** @deprecated Use "run": { "when": "$x", "run": {...} }. Still read; toJSON writes it back as it was read. */
				readonly then: NodeSpec;
				readonly run?: never;
		  }
	);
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
