/**
 * The compiled tree as data: one node type per kind (a union discriminated by `kind`), the compiled pipe
 * that indexes it by path, and the static description of a node. Layer: domain (types plus one pure
 * accessor; no I/O).
 */
import type { Context } from "./context";

export type Mode = "async" | "sync";
export type NodeKind = "pipe" | "step" | "parallel" | "strategy" | "when";

export type Redact = (
	value: unknown,
	info: { path: string; side: "input" | "output" },
) => unknown;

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

/** A user function held by a node, kept with its identity and never called by the domain. */
export type NodeFn<Out = unknown> = (
	state: unknown,
	ctx: Context<unknown>,
) => Out;

/** What every node has, whatever its kind. */
export interface NodeBase<K extends NodeKind> {
	readonly kind: K;
	/** The key; for the root, the pipe name; for a parallel group, its path segment "(a+b)". */
	readonly name: string;
	readonly path: string;
	readonly mode: Mode;
	/** Name in the registry, when the node came from JSON (0.3). */
	readonly ref?: string;
}

interface StepBase extends NodeBase<"step"> {
	readonly options?: StepOptions<unknown, unknown>;
}

/** A step that calls a function. */
export interface FnStep extends StepBase {
	readonly fn: NodeFn;
	readonly target?: undefined;
}

/** { run: pipe }: a step whose work is a nested pipe at the same path. */
export interface TargetStep extends StepBase {
	readonly target: PipeNode;
	readonly fn?: undefined;
}

export type StepNode = FnStep | TargetStep;

/** The root of a pipe, or a pipe mounted at a node (its stages compiled again under "path/"). */
export interface PipeNode extends NodeBase<"pipe"> {
	/** Below the root: name of the nested pipe. */
	readonly pipe?: string;
	/** from of a mounted pipe; absent when the whole state is the entry. */
	readonly select?: NodeFn;
	/** Children in order. */
	readonly stages: readonly CompiledNode[];
}

export interface ParallelNode extends NodeBase<"parallel"> {
	/** The branches, in declaration order. */
	readonly stages: readonly CompiledNode[];
	readonly concurrency?: number;
}

export interface StrategyNode extends NodeBase<"strategy"> {
	readonly selector: NodeFn<string>;
	readonly cases: Readonly<Record<string, CompiledNode>>;
	readonly otherwise?: CompiledNode;
}

/** { when, then }: the target shares the path of the when. */
export interface WhenNode extends NodeBase<"when"> {
	readonly predicate: NodeFn<boolean>;
	readonly target: CompiledNode;
}

/** Each kind and its node type: the table the kind definitions are typed against. */
export interface NodeMap {
	step: StepNode;
	pipe: PipeNode;
	parallel: ParallelNode;
	strategy: StrategyNode;
	when: WhenNode;
}

export type CompiledNode = NodeMap[NodeKind];

export interface Description {
	name: string;
	kind: NodeKind;
	path: string;
	mode: Mode;
	/** Name of a nested pipe. */
	pipe?: string;
	children: Description[];
	/** Strategy cases in declaration order, "otherwise" last. */
	cases?: string[];
	policy?: { retry?: number; timeout?: number; concurrency?: number };
}

export interface CompiledPipe {
	name: string;
	mode: Mode;
	root: PipeNode;
	/** Every node by path, at every level; a step and its target share a path and the outer node is kept. */
	byPath: ReadonlyMap<string, CompiledNode>;
	describe(): Description;
}

/** The policy a node declares: only a step carries one. */
export function optionsOf(
	node: CompiledNode,
): StepOptions<unknown, unknown> | undefined {
	return "options" in node ? node.options : undefined;
}
