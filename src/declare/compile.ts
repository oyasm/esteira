/**
 * Compilation of a pipe definition into the tree the executors walk, with paths by name:
 * `user`, `(profile+orders)`, `profile`, `profile/raw`, `payment`, `payment:card`, `payment:card/auth`.
 * Inserting a step does not change the path of the others. Compiling validates every node and throws
 * EsteiraError "declaration"; user functions are kept as they are (same identity) and never called.
 * Layer: declare.
 */
import { describeNode } from "../domain/describe";
import { factsOf } from "../domain/facts";
import { kindOf } from "../domain/kinds";
import type {
	CompiledNode,
	CompiledPipe,
	Description,
	Mode,
	NodeFn,
	ParallelNode,
	PipeNode,
	StepNode,
	StepOptions,
} from "../domain/node";
import { compileStrategy, compileWhen } from "./compile-branches";
import { compileMap } from "./compile-map";
import {
	type At,
	compileOptions,
	compileUndo,
	declarationError,
	finish,
	isNodeFn,
	isRecord,
	needFunction,
	noAsyncInSync,
	validateName,
} from "./compile-options";
import { compileSleep, compileWait } from "./compile-wait";
import {
	type NodeShape,
	type PipeDef,
	pipeDefOf,
	type StageDef,
	shapeOf,
} from "./nodes";

export { declarationError, validateName };

/** Throws "invalid-node" unless the value is an object (shapeOf has already told its kind apart). */
function literalOf(value: unknown, at: At): Record<string, unknown> {
	if (!isRecord(value))
		throw declarationError("invalid-node", "a node must be an object", at);
	return value;
}

/** A pipe placed at a node: its stages are compiled again under "path/". */
function compileNested(
	def: PipeDef,
	at: At,
	select: NodeFn | undefined,
	undo: { undo?: PipeNode["undo"] } = {},
): PipeNode {
	if (at.mode === "sync" && def.mode === "async") {
		throw declarationError(
			"async-in-sync",
			`the async pipe "${def.name}" cannot be mounted in a sync pipe`,
			at,
		);
	}
	return {
		kind: "pipe",
		name: at.name,
		path: at.path,
		mode: def.mode,
		pipe: def.name,
		...(select !== undefined ? { select } : {}),
		stages: compileStages(def, `${at.path}/`),
		...undo,
	};
}

/** A pipe value, or { pipe, from?, undo? }. */
function compileMount(value: unknown, at: At): PipeNode {
	const direct = pipeDefOf(value);
	if (direct) return finish(compileNested(direct, at, undefined), value);
	const node = literalOf(value, at);
	const def = pipeDefOf(node.pipe);
	if (!def) throw declarationError("invalid-node", "pipe must be a pipe", at);
	const undo = compileUndo(node, at);
	const from = node.from;
	if (from === undefined)
		return finish(compileNested(def, at, undefined, undo), value);
	needFunction(from, at, "from");
	noAsyncInSync(from, at, "from");
	return finish(compileNested(def, at, from, undo), value);
}

function compileFunction(value: unknown, at: At): StepNode {
	needFunction(value, at, "a function node");
	noAsyncInSync(value, at, "function");
	return finish(
		{ kind: "step", name: at.name, path: at.path, mode: at.mode, fn: value },
		value,
	);
}

/** The settle of a { run } node, folded into its policy: only true. */
function withSettle(
	options: StepOptions<unknown, unknown> | undefined,
	settle: unknown,
	at: At,
): StepOptions<unknown, unknown> | undefined {
	if (settle === undefined) return options;
	if (settle !== true)
		throw declarationError("invalid-option", "settle accepts only true", at);
	return { ...options, settle: true };
}

/** { run, ...policy, undo? }: a function, or a pipe as target at the same path. */
function compileRun(value: Record<string, unknown>, at: At): StepNode {
	const options = withSettle(compileOptions(value, at), value.settle, at);
	const undo = compileUndo(value, at);
	if (options?.settle && undo.undo)
		throw declarationError(
			"invalid-option",
			"settle and undo do not go together: a settled node has no output to compensate when it failed",
			at,
		);
	const base = {
		kind: "step",
		name: at.name,
		path: at.path,
		mode: at.mode,
	} as const;
	const target = value.run;
	const policy = options ? { options, ...undo } : undo;
	if (isNodeFn(target)) {
		noAsyncInSync(target, at, "function");
		return finish({ ...base, fn: target, ...policy }, value);
	}
	const inner = shapeOf(target);
	if (inner !== "pipe" && inner !== "mount") {
		throw declarationError(
			"invalid-node",
			"run must be a function, a pipe or { pipe, from }",
			at,
		);
	}
	return finish(
		{ ...base, target: compileMount(target, at), ...policy },
		value,
	);
}

/**
 * The compiler of each node shape (what the literal looks like, not the kind it compiles to: a function and
 * { run } both give a step). Exhaustive over NodeShape, so a new shape fails to compile until it compiles.
 */
const COMPILE: {
	readonly [S in NodeShape]: (value: unknown, at: At) => CompiledNode;
} = {
	function: compileFunction,
	pipe: compileMount,
	mount: compileMount,
	run: (value, at) => compileRun(literalOf(value, at), at),
	when: (value, at) => compileWhen(literalOf(value, at), at, compileValue),
	strategy: (value, at) =>
		compileStrategy(literalOf(value, at), at, compileValue),
	map: (value, at) => compileMap(literalOf(value, at), at, compileValue),
	wait: (value, at) => compileWait(literalOf(value, at), at),
	sleep: (value, at) => compileSleep(literalOf(value, at), at),
};

function compileValue(value: unknown, at: At): CompiledNode {
	const shape = shapeOf(value);
	if (typeof shape === "object")
		throw declarationError(shape.code, shape.message, at);
	return COMPILE[shape](value, at);
}

function compileStages(def: PipeDef, prefix: string): CompiledNode[] {
	const pipe = def.name;
	const seen = new Set<string>();
	const claim = (name: string) => {
		validateName(name, pipe, "step", `${prefix}${name}`);
		if (seen.has(name)) {
			throw declarationError(
				"duplicate-name",
				`the step name "${name}" is already used`,
				{ pipe, path: `${prefix}${name}` },
			);
		}
		seen.add(name);
	};
	return def.stages.map((stage: StageDef) => {
		if (stage.kind === "step") {
			claim(stage.name);
			return compileValue(stage.value, {
				pipe,
				name: stage.name,
				path: `${prefix}${stage.name}`,
				mode: def.mode,
			});
		}
		const group = `(${stage.branches.map(([name]) => name).join("+")})`;
		const branches = stage.branches.map(([name, value]) => {
			claim(name);
			return compileValue(value, {
				pipe,
				name,
				path: `${prefix}${name}`,
				mode: def.mode,
			});
		});
		const node: ParallelNode = {
			kind: "parallel",
			name: group,
			path: `${prefix}${group}`,
			mode: def.mode,
			stages: Object.freeze(branches),
			...(stage.concurrency !== undefined
				? { concurrency: stage.concurrency }
				: {}),
			...(stage.settle ? { settle: stage.settle } : {}),
			...(stage.needs ? { needs: stage.needs } : {}),
		};
		return Object.freeze(node);
	});
}

function index(node: CompiledNode, byPath: Map<string, CompiledNode>): void {
	if (!byPath.has(node.path)) byPath.set(node.path, node);
	for (const child of kindOf(node).children(node)) index(child, byPath);
}

/** @internal Compiles a pipe definition; nested pipes are compiled again under each mount prefix. */
export function compilePipe(def: PipeDef): CompiledPipe {
	if (typeof def.name !== "string" || def.name === "") {
		throw declarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
	if (def.stages.length === 0) {
		throw declarationError("empty-pipe", "a pipe needs at least one stage", {
			pipe: def.name,
		});
	}
	const root: PipeNode = Object.freeze({
		kind: "pipe",
		name: def.name,
		path: "",
		mode: def.mode,
		stages: Object.freeze(compileStages(def, "")),
	});
	const byPath = new Map<string, CompiledNode>();
	index(root, byPath);
	let description: Description | undefined;
	return Object.freeze({
		name: def.name,
		mode: def.mode,
		root,
		byPath,
		facts: factsOf(root),
		describe: () => {
			description ??= describeNode(root);
			return description;
		},
	});
}

/**
 * @internal Compiles one node value placed at a path (for replace), with the validation of a declaration.
 * A nested pipe is compiled under "path/".
 */
export function compileNode(
	value: unknown,
	at: { name: string; path: string; mode: Mode; pipe?: string },
): CompiledNode {
	return compileValue(value, {
		pipe: at.pipe ?? "",
		name: at.name,
		path: at.path,
		mode: at.mode,
	});
}
