/**
 * The compiled tree as data: one node type per kind (a union discriminated by `kind`), the compiled pipe
 * that indexes it by path, and the static description of a node. Layer: domain (types plus one pure
 * accessor; no I/O).
 */
import type { Context } from "./context";
import type { PipeFacts } from "./facts";
import { kindOf } from "./kinds";

/** How a pipe runs: "async" (run returns a promise) or "sync" (run returns the output). */
export type Mode = "async" | "sync";
/**
 * What a node is.
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
export type NodeKind =
	| "pipe"
	| "step"
	| "parallel"
	| "strategy"
	| "when"
	| "map"
	| "wait";

/** Gives the value an event carries in place of an input or output (capture). */
export type Redact = (
	value: unknown,
	info: { path: string; side: "input" | "output" },
) => unknown;

export interface RetryOptions {
	/** Extra attempts: the total is times + 1. */
	times: number;
	delay?: number | ((attempt: number) => number);
	when?: (error: unknown) => boolean;
	/** An output it refuses fails the attempt: retried like an error, and "unmet" once no attempt is left. */
	until?: (output: unknown) => unknown;
}

/** Policy of a step, as the compiled tree carries it (a codec is unfolded into encode and decode). */
export interface StepOptions<Out = unknown, Encoded = unknown> {
	retry?: RetryOptions;
	timeout?: number;
	/** With timeout: a retry starts only after the timed-out attempt settles (timeout: { ms, settle: true }). */
	timeoutSettle?: true;
	/**
	 * The node's outcome enters the state instead of its failure: { ok: true, value } or { ok: false, error },
	 * and the run goes on ({ run, settle: true }).
	 */
	settle?: true;
	capture?: false | Redact;
	encode?: (value: Out) => Encoded;
	decode?: (data: Encoded) => Out;
	snapshot?: false;
}

/** @internal A user function held by a node, kept with its identity and never called by the domain. */
export type NodeFn<Out = unknown> = (
	state: unknown,
	ctx: Context<unknown>,
) => Out;

/**
 * @internal The compensation of a node (saga): called with the output of the node, the state of its level and
 * a ctx when the run fails after the node completed. Kept with its identity and never called by the domain.
 */
export type UndoFn = (
	output: unknown,
	state: unknown,
	ctx: Context<unknown>,
) => unknown;

/** @internal What every node has, whatever its kind. */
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
	/** { run, undo }: compensates the step when the run fails later. */
	readonly undo?: UndoFn;
}

/** @internal A step that calls a function. */
export interface FnStep extends StepBase {
	readonly fn: NodeFn;
	readonly target?: undefined;
}

/** @internal { run: pipe }: a step whose work is a nested pipe at the same path. */
export interface TargetStep extends StepBase {
	readonly target: PipeNode;
	readonly fn?: undefined;
}

/** @internal */
export type StepNode = FnStep | TargetStep;

/** @internal The root of a pipe, or a pipe mounted at a node (its stages compiled again under "path/"). */
export interface PipeNode extends NodeBase<"pipe"> {
	/** Below the root: name of the nested pipe. */
	readonly pipe?: string;
	/** from of a mounted pipe; absent when the whole state is the entry. */
	readonly select?: NodeFn;
	/** Children in order. */
	readonly stages: readonly CompiledNode[];
	/** { pipe, from, undo }: compensates the mounted pipe when the run fails later. */
	readonly undo?: UndoFn;
}

/** @internal */
export interface ParallelNode extends NodeBase<"parallel"> {
	/** The branches, in declaration order. */
	readonly stages: readonly CompiledNode[];
	readonly concurrency?: number;
	/** Each branch enters the state as { ok, value } or { ok: false, error }; a failure does not stop the others. */
	readonly settle?: true;
	/**
	 * By branch name, the sibling branches it waits for, in the order declared (only branches that need at least
	 * one; absent when none does). Validated when declared: sibling names, no self, no repeat, no cycle.
	 */
	readonly needs?: Readonly<Record<string, readonly string[]>>;
}

/** @internal */
export interface StrategyNode extends NodeBase<"strategy"> {
	readonly selector: NodeFn<string>;
	readonly cases: Readonly<Record<string, CompiledNode>>;
	readonly otherwise?: CompiledNode;
}

/** @internal { when, run }: the target shares the path of the when. */
export interface WhenNode extends NodeBase<"when"> {
	readonly predicate: NodeFn<boolean>;
	readonly target: CompiledNode;
}

/**
 * @internal { map, run, ...policy }: runs its target once per item of the list map gives. The target is
 * compiled at the template path "path/~" (what describe, version and byPath hold) and, for each item, at
 * "path/~i", where it runs in a level of its own whose state is { input: item }.
 */
export interface MapNode extends NodeBase<"map"> {
	/** Gives the list from the state (the "map" key). */
	readonly select: NodeFn;
	/** The target at the template path "path/~". */
	readonly target: CompiledNode;
	/** The target at the path of item index ("path/~3"), compiled once per index. */
	readonly item: (index: number) => CompiledNode;
	/** How many items run at once; 1 by default. */
	readonly concurrency?: number;
	/** Each item enters the output as { ok, value } or { ok: false, error }; a failure does not stop the others. */
	readonly settle?: true;
	/** retry, timeout and capture of the map as a whole. */
	readonly options?: StepOptions<unknown, unknown>;
}

/**
 * @internal { wait: { data?, validate?, deadline? } }: a node that suspends the run until a signal arrives.
 * Without a signal it ends "suspended" (the run stops and hands back a snapshot); resumed with a signal for
 * its path or token, its output is the payload, passed through validate when there is one.
 */
export interface WaitNode extends NodeBase<"wait"> {
	/** Gives what the host is told about the wait (the waits of the outcome, snapshot.suspended). */
	readonly data?: NodeFn;
	/** Checks the payload of the signal and gives the output; what it throws refuses the signal (resume rejects with it and the run stays suspended). */
	readonly validate?: (raw: unknown) => unknown;
	/** Ms after the suspension by which the host should act; data for the host, the run never sleeps. */
	readonly deadline?: number;
	/**
	 * A sleep ({ sleep: { for } | { until } }): the time it wakes up, as ms after the suspension or as a time of
	 * the run clock computed from the state. Without it the node is a wait for a signal.
	 */
	readonly wake?: { readonly for: number } | { readonly until: NodeFn };
}

/** @internal Each kind and its node type: the table the kind definitions are typed against. */
export interface NodeMap {
	step: StepNode;
	pipe: PipeNode;
	parallel: ParallelNode;
	strategy: StrategyNode;
	when: WhenNode;
	map: MapNode;
	wait: WaitNode;
}

/** @internal */
export type CompiledNode = NodeMap[NodeKind];

/** The static tree of a pipe (pipe.describe()), without running anything: what renderTree and toMermaid draw. */
export interface Description {
	/** The node's key; for the root, the pipe name; for a parallel group, "(a+b)". */
	name: string;
	/** What the node is. */
	kind: NodeKind;
	/** Full path of the node ("" for the root). */
	path: string;
	/** Mode of the pipe the node belongs to. */
	mode: Mode;
	/** Name of a nested pipe. */
	pipe?: string;
	/** Nodes below this one, in order. */
	children: Description[];
	/** Strategy cases in declaration order, "otherwise" last. */
	cases?: string[];
	/**
	 * The declared policy: retry times, timeout ms, concurrency, settle for a group that settles its branches, and
	 * needs for a group whose branches wait for siblings (by branch name, the branches it needs).
	 */
	policy?: {
		retry?: number;
		timeout?: number;
		concurrency?: number;
		settle?: true;
		needs?: Record<string, string[]>;
	};
}

/** @internal */
export interface CompiledPipe {
	name: string;
	mode: Mode;
	root: PipeNode;
	/** Every node by path, at every level; a step and its target share a path and the outer node is kept. */
	byPath: ReadonlyMap<string, CompiledNode>;
	/** Worked out at compile time: what decides how a run of the pipe is set up. */
	readonly facts: PipeFacts;
	describe(): Description;
}

/** @internal The policy a node declares: a step and a map carry one. */
export function optionsOf(
	node: CompiledNode,
): StepOptions<unknown, unknown> | undefined {
	return "options" in node ? node.options : undefined;
}

/**
 * @internal The compensation of a node, if any: its own undo, or the undo of the target it runs at the same
 * path (a when, a step that runs { pipe, from, undo }).
 */
export function undoOf(node: CompiledNode): UndoFn | undefined {
	return kindOf(node).undo(node);
}

/**
 * @internal Whether the outcome of the node enters the state ({ run, settle: true }): a step with settle, or a
 * when whose run has it (they share a path).
 */
export function outcomeOf(node: CompiledNode): boolean {
	if (node.kind === "step") return node.options?.settle === true;
	if (node.kind === "when") return outcomeOf(node.target);
	return false;
}
