/**
 * Compilation of a pipe definition into the tree the executors walk, with paths by name:
 * `user`, `(profile+orders)`, `profile`, `profile/raw`, `payment`, `payment:card`, `payment:card/auth`.
 * Inserting a step does not change the path of the others. Compiling validates every node and throws
 * DeclarationError; user functions are kept as they are (same identity) and never called.
 * Layer: declare.
 */
import { describeNode } from "../domain/describe";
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
	StrategyNode,
	WhenNode,
} from "../domain/node";
import { type NameRole, nameProblem } from "../domain/path";
import type { Codec } from "../types";
import {
	type PipeDef,
	pipeDefOf,
	refOf,
	type StageDef,
	shapeOf,
} from "./nodes";

export type DeclarationCode =
	| "invalid-pipe-name"
	| "empty-pipe"
	| "invalid-name"
	| "reserved-name"
	| "duplicate-name"
	| "stage-keys"
	| "invalid-node"
	| "invalid-option"
	| "empty-cases"
	| "otherwise-conflict"
	| "sync-timeout"
	| "sync-delay"
	| "sync-concurrency"
	| "async-in-sync";

/** A pipe declaration that cannot run: thrown when the pipe is declared. */
export class DeclarationError extends Error {
	override readonly name = "DeclarationError";
	readonly code: DeclarationCode;
	/** The pipe being declared. */
	readonly pipe: string;
	/** Path of the offending node or name, when known. */
	readonly path: string;
	constructor(
		code: DeclarationCode,
		message: string,
		info: { pipe?: string; path?: string } = {},
	) {
		const pipe = info.pipe ?? "";
		const path = info.path ?? "";
		const where = [pipe && `pipe "${pipe}"`, path && `at "${path}"`]
			.filter(Boolean)
			.join(" ");
		super(`esteira: ${message}${where ? ` (${where})` : ""}`);
		this.code = code;
		this.pipe = pipe;
		this.path = path;
	}
}

/** @internal Throws DeclarationError for a malformed or reserved name. Case names may be "input" or "parallel". */
export function validateName(
	name: unknown,
	pipe: string,
	kind: NameRole,
	path: string = String(name),
): void {
	const problem = nameProblem(name, kind);
	if (problem)
		throw new DeclarationError(problem.code, problem.message, { pipe, path });
}

interface At {
	/** Name of the pipe whose declaration is being compiled (for errors). */
	readonly pipe: string;
	readonly name: string;
	readonly path: string;
	/** Mode of the enclosing pipe. */
	readonly mode: Mode;
}

function isAsyncFunction(fn: unknown): boolean {
	return typeof fn === "function" && fn.constructor?.name === "AsyncFunction";
}

function noAsyncInSync(fn: unknown, at: At, what: string): void {
	if (at.mode === "sync" && isAsyncFunction(fn)) {
		throw new DeclarationError(
			"async-in-sync",
			`a sync pipe cannot have an async ${what}`,
			at,
		);
	}
}

/** A function value, typed as the node function it becomes: typeof is all JavaScript can check. */
function isNodeFn<Out = unknown>(value: unknown): value is NodeFn<Out> {
	return typeof value === "function";
}

function needFunction<Out = unknown>(
	value: unknown,
	at: At,
	what: string,
): asserts value is NodeFn<Out> {
	if (!isNodeFn<Out>(value)) {
		throw new DeclarationError(
			"invalid-node",
			`${what} must be a function`,
			at,
		);
	}
}

const isCount = (n: unknown, min: number): n is number =>
	typeof n === "number" && Number.isInteger(n) && n >= min;

/** Validates the policy of a { run } node and returns it in its compiled form (codec unfolded). */
function compileOptions(
	node: Record<string, unknown>,
	at: At,
): StepOptions<unknown, unknown> | undefined {
	const options: StepOptions<unknown, unknown> = {};
	const bad = (message: string): never => {
		throw new DeclarationError("invalid-option", message, at);
	};
	if (node.retry !== undefined) {
		const retry = node.retry;
		if (typeof retry !== "object" || retry === null)
			bad("retry must be { times, delay?, when? }");
		const { times, delay, when, ...rest } = retry as Record<string, unknown>;
		if (Object.keys(rest).length > 0)
			bad(`unknown retry key ${Object.keys(rest).join(", ")}`);
		if (!isCount(times, 0)) bad("retry.times must be an integer >= 0");
		if (delay !== undefined) {
			if (at.mode === "sync") {
				throw new DeclarationError(
					"sync-delay",
					"a sync pipe retries at once: retry.delay is not accepted",
					at,
				);
			}
			if (
				typeof delay !== "function" &&
				!(typeof delay === "number" && Number.isFinite(delay) && delay >= 0)
			) {
				bad("retry.delay must be a number >= 0 or a function");
			}
		}
		if (when !== undefined && typeof when !== "function")
			bad("retry.when must be a function");
		options.retry = {
			times: times as number,
			...(delay !== undefined
				? { delay: delay as number | ((attempt: number) => number) }
				: {}),
			...(when !== undefined
				? { when: when as (error: unknown) => boolean }
				: {}),
		};
	}
	if (node.timeout !== undefined) {
		if (at.mode === "sync")
			throw new DeclarationError(
				"sync-timeout",
				"a sync pipe has no timeout",
				at,
			);
		const timeout = node.timeout;
		if (
			!(typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0)
		)
			bad("timeout must be a number > 0");
		options.timeout = timeout as number;
	}
	if (node.capture !== undefined) {
		if (node.capture !== false && typeof node.capture !== "function")
			bad("capture must be false or a redact function");
		options.capture = node.capture as StepOptions["capture"];
	}
	if (node.codec !== undefined) {
		if (node.encode !== undefined || node.decode !== undefined)
			bad("use codec or encode/decode, not both");
		const c = node.codec as Partial<Codec> | null;
		if (
			typeof c !== "object" ||
			c === null ||
			typeof c.encode !== "function" ||
			typeof c.decode !== "function"
		) {
			bad("codec must be codec(encode, decode)");
		}
		options.encode = (c as Codec).encode;
		options.decode = (c as Codec).decode;
	} else if (node.encode !== undefined || node.decode !== undefined) {
		if (
			typeof node.encode !== "function" ||
			typeof node.decode !== "function"
		) {
			bad("encode and decode go together, both functions");
		}
		options.encode = node.encode as (value: unknown) => unknown;
		options.decode = node.decode as (data: unknown) => unknown;
	}
	if (node.snapshot !== undefined) {
		if (node.snapshot !== false) bad("snapshot accepts only false");
		options.snapshot = false;
	}
	return Object.keys(options).length > 0 ? options : undefined;
}

/** Freezes a compiled node, with the registry name its value was marked with (JSON), if any. */
function finish<N extends CompiledNode>(node: N, value: unknown): N {
	const ref = refOf(value);
	return Object.freeze(ref === undefined ? node : { ...node, ref });
}

/** A pipe placed at a node: its stages are compiled again under "path/". */
function compileNested(
	def: PipeDef,
	at: At,
	select: NodeFn | undefined,
): PipeNode {
	if (at.mode === "sync" && def.mode === "async") {
		throw new DeclarationError(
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
	};
}

/** A pipe value, or { pipe, from? }. */
function compileMount(value: unknown, at: At): PipeNode {
	const direct = pipeDefOf(value);
	if (direct) return finish(compileNested(direct, at, undefined), value);
	const node = value as { pipe: unknown; from?: unknown };
	const def = pipeDefOf(node.pipe);
	if (!def)
		throw new DeclarationError("invalid-node", "pipe must be a pipe", at);
	const from = node.from;
	if (from === undefined)
		return finish(compileNested(def, at, undefined), value);
	needFunction(from, at, "from");
	noAsyncInSync(from, at, "from");
	return finish(compileNested(def, at, from), value);
}

function compileFunction(value: unknown, at: At): StepNode {
	needFunction(value, at, "a function node");
	noAsyncInSync(value, at, "function");
	return finish(
		{ kind: "step", name: at.name, path: at.path, mode: at.mode, fn: value },
		value,
	);
}

/** { run, ...policy }: a function, or a pipe as target at the same path. */
function compileRun(value: Record<string, unknown>, at: At): StepNode {
	const options = compileOptions(value, at);
	const base = {
		kind: "step",
		name: at.name,
		path: at.path,
		mode: at.mode,
	} as const;
	const target = value.run;
	const policy = options ? { options } : {};
	if (isNodeFn(target)) {
		noAsyncInSync(target, at, "function");
		return finish({ ...base, fn: target, ...policy }, value);
	}
	const inner = shapeOf(target);
	if (inner !== "pipe" && inner !== "mount") {
		throw new DeclarationError(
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
 * The target of a when, as a node value: { when, run } targets run, { when, run, ...policy } targets
 * { run, ...policy } (the shape { when, then: { run, ...policy } } had), and the deprecated { when, then }
 * targets then. Both spellings compile to the same tree, so describe, version and snapshots agree.
 */
function whenTarget(value: Record<string, unknown>, at: At): unknown {
	if (Object.hasOwn(value, "then")) {
		if (value.then === undefined)
			throw new DeclarationError("invalid-node", "when needs run", at);
		return value.then;
	}
	const { when: _predicate, ...run } = value;
	if (run.run === undefined)
		throw new DeclarationError("invalid-node", "when needs run", at);
	return Object.keys(run).length === 1 ? run.run : run;
}

function compileWhen(value: Record<string, unknown>, at: At): WhenNode {
	const predicate = value.when;
	needFunction<boolean>(predicate, at, "when");
	noAsyncInSync(predicate, at, "when predicate");
	const target = compileValue(whenTarget(value, at), at);
	return finish(
		{
			kind: "when",
			name: at.name,
			path: at.path,
			mode: at.mode,
			predicate,
			target,
		},
		value,
	);
}

function compileStrategy(
	value: { strategy: unknown; cases: unknown; otherwise?: unknown },
	at: At,
): StrategyNode {
	const selector = value.strategy;
	needFunction<string>(selector, at, "strategy");
	noAsyncInSync(selector, at, "strategy selector");
	const declared = value.cases;
	if (
		!(typeof declared === "object" && declared !== null) ||
		Object.keys(declared).length === 0
	) {
		throw new DeclarationError(
			"empty-cases",
			"a strategy needs at least one case",
			at,
		);
	}
	const names = Object.keys(declared);
	if (value.otherwise !== undefined && names.includes("otherwise")) {
		throw new DeclarationError(
			"otherwise-conflict",
			'a case named "otherwise" cannot be used with the otherwise option',
			at,
		);
	}
	const cases: Record<string, CompiledNode> = Object.create(null);
	for (const name of names) {
		const path = `${at.path}:${name}`;
		validateName(name, at.pipe, "case", path);
		cases[name] = compileValue((declared as Record<string, unknown>)[name], {
			...at,
			name,
			path,
		});
	}
	const otherwise =
		value.otherwise === undefined
			? {}
			: {
					otherwise: compileValue(value.otherwise, {
						...at,
						name: "otherwise",
						path: `${at.path}:otherwise`,
					}),
				};
	return finish(
		{
			kind: "strategy",
			name: at.name,
			path: at.path,
			mode: at.mode,
			selector,
			cases: Object.freeze(cases),
			...otherwise,
		},
		value,
	);
}

function compileValue(value: unknown, at: At): CompiledNode {
	const shape = shapeOf(value);
	if (typeof shape === "object")
		throw new DeclarationError(shape.code, shape.message, at);
	switch (shape) {
		case "function":
			return compileFunction(value, at);
		case "pipe":
		case "mount":
			return compileMount(value, at);
		case "run":
			return compileRun(value as Record<string, unknown>, at);
		case "when":
			return compileWhen(value as Record<string, unknown>, at);
		case "strategy":
			return compileStrategy(
				value as { strategy: unknown; cases: unknown; otherwise?: unknown },
				at,
			);
	}
}

function compileStages(def: PipeDef, prefix: string): CompiledNode[] {
	const pipe = def.name;
	const seen = new Set<string>();
	const claim = (name: string) => {
		validateName(name, pipe, "step", `${prefix}${name}`);
		if (seen.has(name)) {
			throw new DeclarationError(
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
		throw new DeclarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
	if (def.stages.length === 0) {
		throw new DeclarationError(
			"empty-pipe",
			"a pipe needs at least one stage",
			{ pipe: def.name },
		);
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
