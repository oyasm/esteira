/**
 * Compilation of a pipe definition into the tree the executors walk, with paths by name:
 * `user`, `(profile+orders)`, `profile`, `profile/raw`, `payment`, `payment:card`, `payment:card/auth`.
 * Inserting a step does not change the path of the others. Compiling validates every node and throws
 * DeclarationError; user functions are kept as they are (same identity) and never called.
 */
import { describeNode } from "./describe";
import {
	type PipeDef,
	pipeDefOf,
	refOf,
	type StageDef,
	shapeOf,
} from "./nodes";
import type { Codec, Context, Mode, NodeKind, StepOptions } from "./types";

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
	root: CompiledNode;
	/** Every node by path, at every level; a step and its target share a path and the outer node is kept. */
	byPath: ReadonlyMap<string, CompiledNode>;
	describe(): Description;
}

export interface CompiledNode {
	kind: NodeKind;
	/** The key; for the root, the pipe name; for a parallel group, its path segment "(a+b)". */
	name: string;
	path: string;
	mode: Mode;
	/** kind "pipe" below the root: name of the nested pipe. */
	pipe?: string;
	fn?: (state: unknown, ctx: Context<unknown>) => unknown;
	/** { run: pipe } and { when, then }: same path as the outer node. */
	target?: CompiledNode;
	/** from of a mounted pipe; absent when the whole state is the entry. */
	select?: (state: unknown, ctx: Context<unknown>) => unknown;
	selector?: (state: unknown, ctx: Context<unknown>) => string;
	predicate?: (state: unknown, ctx: Context<unknown>) => boolean;
	cases?: Readonly<Record<string, CompiledNode>>;
	otherwise?: CompiledNode;
	/** Children in order; in a parallel group, the branches. */
	stages?: readonly CompiledNode[];
	concurrency?: number;
	options?: StepOptions<unknown, unknown>;
	/** Name in the registry, when the node came from JSON (0.3). */
	ref?: string;
}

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

const FORBIDDEN = /[/:+()]/;
const RESERVED_STEP = new Set(["input", "parallel"]);
const RESERVED_ANY = new Set(["__proto__", "constructor", "prototype"]);

/** @internal Throws DeclarationError for a malformed or reserved name. Case names may be "input" or "parallel". */
export function validateName(
	name: unknown,
	pipe: string,
	kind: "step" | "case",
	path: string = String(name),
): void {
	if (typeof name !== "string" || name === "") {
		throw new DeclarationError(
			"invalid-name",
			`a ${kind} name must be a non-empty string`,
			{ pipe, path },
		);
	}
	if (FORBIDDEN.test(name) || name.startsWith("$") || name.startsWith("~")) {
		throw new DeclarationError(
			"invalid-name",
			`the ${kind} name "${name}" cannot contain / : + ( ) nor start with $ or ~`,
			{ pipe, path },
		);
	}
	if (RESERVED_ANY.has(name) || (kind === "step" && RESERVED_STEP.has(name))) {
		throw new DeclarationError(
			"reserved-name",
			`"${name}" is a reserved name`,
			{ pipe, path },
		);
	}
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

function needFunction(value: unknown, at: At, what: string): void {
	if (typeof value !== "function") {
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

function finish(node: CompiledNode, value: unknown): CompiledNode {
	const ref = refOf(value);
	if (ref !== undefined) node.ref = ref;
	return Object.freeze(node);
}

/** A pipe placed at a node: its stages are compiled again under "path/". */
function compileNested(def: PipeDef, at: At, select: unknown): CompiledNode {
	if (at.mode === "sync" && def.mode === "async") {
		throw new DeclarationError(
			"async-in-sync",
			`the async pipe "${def.name}" cannot be mounted in a sync pipe`,
			at,
		);
	}
	const node: CompiledNode = {
		kind: "pipe",
		name: at.name,
		path: at.path,
		mode: def.mode,
		pipe: def.name,
	};
	if (select !== undefined) node.select = select as CompiledNode["select"];
	node.stages = compileStages(def, `${at.path}/`);
	return node;
}

function compileValue(value: unknown, at: At): CompiledNode {
	const shape = shapeOf(value);
	if (typeof shape === "object")
		throw new DeclarationError(shape.code, shape.message, at);
	switch (shape) {
		case "function": {
			noAsyncInSync(value, at, "function");
			return finish(
				{
					kind: "step",
					name: at.name,
					path: at.path,
					mode: at.mode,
					fn: value as CompiledNode["fn"],
				},
				value,
			);
		}
		case "pipe":
			return finish(
				compileNested(pipeDefOf(value) as PipeDef, at, undefined),
				value,
			);
		case "mount": {
			const node = value as { pipe: unknown; from?: unknown };
			const def = pipeDefOf(node.pipe);
			if (!def)
				throw new DeclarationError("invalid-node", "pipe must be a pipe", at);
			if (node.from !== undefined) {
				needFunction(node.from, at, "from");
				noAsyncInSync(node.from, at, "from");
			}
			return finish(compileNested(def, at, node.from), value);
		}
		case "run": {
			const node = value as Record<string, unknown>;
			const options = compileOptions(node, at);
			const target = node.run;
			const out: CompiledNode = {
				kind: "step",
				name: at.name,
				path: at.path,
				mode: at.mode,
			};
			if (typeof target === "function") {
				noAsyncInSync(target, at, "function");
				out.fn = target as CompiledNode["fn"];
			} else {
				const inner = shapeOf(target);
				if (inner !== "pipe" && inner !== "mount") {
					throw new DeclarationError(
						"invalid-node",
						"run must be a function, a pipe or { pipe, from }",
						at,
					);
				}
				out.target = compileValue(target, at);
			}
			if (options) out.options = options;
			return finish(out, value);
		}
		case "when": {
			const node = value as { when: unknown; then: unknown };
			needFunction(node.when, at, "when");
			noAsyncInSync(node.when, at, "when predicate");
			if (node.then === undefined)
				throw new DeclarationError("invalid-node", "when needs then", at);
			const target = compileValue(node.then, at);
			return finish(
				{
					kind: "when",
					name: at.name,
					path: at.path,
					mode: at.mode,
					predicate: node.when as CompiledNode["predicate"],
					target,
				},
				value,
			);
		}
		case "strategy": {
			const node = value as {
				strategy: unknown;
				cases: unknown;
				otherwise?: unknown;
			};
			needFunction(node.strategy, at, "strategy");
			noAsyncInSync(node.strategy, at, "strategy selector");
			if (
				!(typeof node.cases === "object" && node.cases !== null) ||
				Object.keys(node.cases).length === 0
			) {
				throw new DeclarationError(
					"empty-cases",
					"a strategy needs at least one case",
					at,
				);
			}
			const names = Object.keys(node.cases);
			if (node.otherwise !== undefined && names.includes("otherwise")) {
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
				cases[name] = compileValue(
					(node.cases as Record<string, unknown>)[name],
					{ ...at, name, path },
				);
			}
			const out: CompiledNode = {
				kind: "strategy",
				name: at.name,
				path: at.path,
				mode: at.mode,
				selector: node.strategy as CompiledNode["selector"],
				cases: Object.freeze(cases),
			};
			if (node.otherwise !== undefined) {
				out.otherwise = compileValue(node.otherwise, {
					...at,
					name: "otherwise",
					path: `${at.path}:otherwise`,
				});
			}
			return finish(out, value);
		}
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
		const node: CompiledNode = {
			kind: "parallel",
			name: group,
			path: `${prefix}${group}`,
			mode: def.mode,
			stages: Object.freeze(branches),
		};
		if (stage.concurrency !== undefined) node.concurrency = stage.concurrency;
		return Object.freeze(node);
	});
}

function index(node: CompiledNode, byPath: Map<string, CompiledNode>): void {
	if (!byPath.has(node.path)) byPath.set(node.path, node);
	if (node.target) index(node.target, byPath);
	for (const child of node.stages ?? []) index(child, byPath);
	for (const child of Object.values(node.cases ?? {})) index(child, byPath);
	if (node.otherwise) index(node.otherwise, byPath);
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
	const root: CompiledNode = Object.freeze({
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
