/**
 * The types of the UI model: the registry manifest, the result of an edit and the shapes of blocks and scope.
 * Layer: ui-model
 */
import type { PipeSpec, SpecIssue } from "@esteira/core/spec";

/** One stage of a spec: one key (the step name) with its node, or a parallel group. */
export type StageSpec = PipeSpec["stages"][number];
/** The group form of a stage. */
export type ParallelStage = Extract<StageSpec, { readonly parallel: unknown }>;
/** A node of a spec: a use, pipe, strategy, when, value, map or wait. */
export type NodeSpec = ParallelStage["parallel"][string];

/** A JSON Schema, as the editor receives it from the registry. */
export type JSONSchema = { readonly [keyword: string]: unknown };

/** What an editor knows of one registered function. */
export interface FunctionManifest {
	readonly title?: string;
	readonly description?: string;
	/** What the function reads (the value of from, or the state). */
	readonly input?: JSONSchema;
	/** What it gives: the type of the step in scope. */
	readonly output?: JSONSchema;
}

/** What an editor knows of one registered pipe. */
export interface PipeManifest {
	readonly title?: string;
	readonly description?: string;
	/** "async" by default; a sync pipe can be mounted in a sync pipe, an async one cannot. */
	readonly mode?: "async" | "sync";
}

/** What an editor knows of one registered Standard Schema. */
export interface SchemaManifest {
	readonly title?: string;
	readonly description?: string;
	/** The JSON Schema of what it gives, when the schema library can tell (`~standard.jsonSchema`). */
	readonly jsonSchema?: JSONSchema;
}

/** What the editor knows of the registry, without the functions: names, titles and schemas. */
export interface RegistryManifest {
	readonly functions: { readonly [name: string]: FunctionManifest };
	readonly pipes?: { readonly [name: string]: PipeManifest };
	readonly codecs?: readonly string[];
	readonly retryWhen?: readonly string[];
	/** The Standard Schemas of registry.schemas: the root input and output, and wait validate. */
	readonly schemas?: { readonly [name: string]: SchemaManifest };
}

/** The result of an edit: the new spec, or the same one and the issues that stopped it (never a throw). */
export interface EditResult {
	readonly spec: PipeSpec;
	readonly issues: SpecIssue[];
}

/** The policy keys of a node (and the limits of a parallel stage or a map); undefined removes the key. */
export interface PolicyPatch {
	readonly retry?:
		| { times: number; delay?: number; when?: string; until?: unknown }
		| undefined;
	readonly timeout?: number | { ms: number; settle?: true } | undefined;
	readonly capture?: false | undefined;
	readonly codec?: string | undefined;
	readonly snapshot?: false | undefined;
	readonly undo?: { use: string } | undefined;
	readonly concurrency?: number | undefined;
	readonly settle?: true | undefined;
}

/** The name of a policy key: what setPolicy writes and policyKeysOf lists. */
export type PolicyKey = keyof PolicyPatch;

/** What a node is, one per shape of the spec. */
export type NodeShape =
	| "use"
	| "pipe"
	| "strategy"
	| "when"
	| "value"
	| "map"
	| "wait"
	| "sleep"
	| "opaque";

/** What a JSON Pointer can select: a pipe spec (the root or an inline pipe), a stage, a parallel stage or a node. */
export type BlockKind = "root" | "stage" | "parallel" | NodeShape;

/** The block a JSON Pointer selects. */
export interface Block {
	readonly pointer: string;
	readonly kind: BlockKind;
	readonly value: unknown;
}

/** A block of the vertical column. */
export interface LayoutBlock {
	readonly pointer: string;
	readonly kind: BlockKind;
	/** 0 for the stages of the pipe; one more for each container (lane, branch, inline pipe) around it. */
	readonly depth: number;
	/** The step name, or what the node does when it has no name (a case body). */
	readonly label: string;
	/** The branch or case the block sits in, when its container draws lanes (parallel, strategy). */
	readonly lane?: string;
}

/** A path a block can read. */
export interface ScopeEntry {
	/** Like "$user.id". */
	readonly path: string;
	readonly origin: "input" | "parent" | "step" | "item";
	/** The JSON Schema of the value, when the manifest says what the step gives. */
	readonly schema?: JSONSchema;
}
