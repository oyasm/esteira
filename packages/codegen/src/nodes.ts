/**
 * Node specs as TypeScript node literals: use, value, pipe, strategy, when, map and wait, each with the
 * policy keys it carries, written as fromJSON builds them (a registered function called with the template of
 * "from" and the ctx, a when target with the policy of the when, a mounted pipe with its entry).
 * Layer: packages (codegen).
 */
import type { ImportKind } from "./names";
import { arrow, type Code, cast, type Entry, object, print } from "./print";
import { itemScope, type Scope, untilScope } from "./scope";
import { sourceCode, templateCode } from "./template";

/** What a node needs from the file being generated. */
export interface Generator {
	/** The local name of a registry entry, imported once. */
	imported(kind: ImportKind, name: string): string;
	/** Whether options.imports has an entry for a registry name. */
	has(kind: ImportKind, name: string): boolean;
	/** The const of an inline pipe, declared before the code that mounts it. */
	inline(spec: Spec, mode: Mode): string;
}

export type Mode = "async" | "sync";
export type Spec = { readonly [key: string]: unknown };

/** Where a node is written: its scope, the mode of its pipe and whether it is the run of a map item. */
export interface Level {
	readonly scope: Scope;
	readonly mode: Mode;
	readonly item: boolean;
	/**
	 * Whether the state `s` is annotated `any`: a branch with `needs` reads sibling outputs that TypeScript
	 * cannot infer inside the same literal, the same limit as the item of a map.
	 */
	readonly annotated?: boolean;
}

export const isSpec = (value: unknown): value is Spec =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const specAt = (s: Spec, key: string): Spec => {
	const value = s[key];
	if (!isSpec(value))
		throw new TypeError(`@esteira/codegen: "${key}" must be a node object`);
	return value;
};
const text = (s: Spec, key: string): string => String(s[key]);

/**
 * A lambda of the level; ctx is declared only when the body reads it. The parameters of a map item are not
 * inferred by pipe(), so they are typed any there, and the return type is written when given (the item run
 * is checked against its own output, which TypeScript cannot infer through a generic call).
 */
function lambda(level: Level, body: Code, returns?: string): Code {
	const ctx = /\bctx\b/.test(print(body)) ? ", ctx" : "";
	if (level.annotated === true && !level.item)
		return arrow(`(s: any${ctx ? ", ctx: any" : ""})`, body);
	if (!level.item) return arrow(`(s${ctx})`, body);
	const type = returns === undefined ? "" : `: ${returns}`;
	return arrow(`(s: any${ctx ? ", ctx: any" : ""})${type}`, body);
}

/** The policy keys of a node (retry, timeout, capture, codec, snapshot, undo), as a node literal takes them. */
export function policyEntries(gen: Generator, s: Spec): Entry[] {
	const entries: Entry[] = [];
	if (isSpec(s.retry)) entries.push(["retry", retryCode(gen, s.retry)]);
	if (s.timeout !== undefined)
		entries.push(["timeout", JSON.stringify(s.timeout)]);
	if (s.capture === false) entries.push(["capture", "false"]);
	if (typeof s.codec === "string") {
		const codec = gen.imported("codecs", s.codec);
		entries.push(["encode", `(value: any) => ${codec}.encode(value)`]);
		entries.push(["decode", `(data: any) => ${codec}.decode(data)`]);
	}
	if (s.snapshot === false) entries.push(["snapshot", "false"]);
	if (s.settle === true && !Object.hasOwn(s, "map"))
		entries.push(["settle", "true"]);
	if (isSpec(s.undo)) {
		const fn = gen.imported("functions", text(s.undo, "use"));
		entries.push([
			"undo",
			`(output: any, _s: unknown, ctx: any) => call(${fn}, output, ctx)`,
		]);
	}
	return entries;
}

function retryCode(gen: Generator, retry: Spec): Code {
	const entries: Entry[] = [["times", JSON.stringify(retry.times)]];
	if (retry.delay !== undefined)
		entries.push(["delay", JSON.stringify(retry.delay)]);
	if (typeof retry.when === "string") {
		const when = gen.imported("retryWhen", retry.when);
		entries.push(["when", `(error: unknown) => ${when}(error) === true`]);
	}
	if (retry.until !== undefined)
		entries.push([
			"until",
			`(output: unknown) => Boolean(${sourceCode(retry.until, untilScope)})`,
		]);
	return object(entries);
}

/** Wraps target in { run, ...policy } when the node has policy keys (what withPolicy builds). */
function withPolicy(gen: Generator, target: Code, s: Spec): Code {
	const policy = policyEntries(gen, s);
	return policy.length > 0 ? object([["run", target], ...policy]) : target;
}

function useCode(gen: Generator, s: Spec, level: Level): Code {
	const fn = gen.imported("functions", text(s, "use"));
	const value = Object.hasOwn(s, "from")
		? print(templateCode(s.from, level.scope))
		: level.scope.whole("s");
	const step = lambda(
		level,
		`call(${fn}, ${value}, ctx)`,
		`ReturnType<typeof ${fn}>`,
	);
	return withPolicy(gen, step, s);
}

function valueNode(gen: Generator, s: Spec, level: Level): Code {
	return withPolicy(gen, lambda(level, templateCode(s.value, level.scope)), s);
}

/**
 * { pipe, from }: a registered or inline pipe; without from, the entry is the state, or the item in a map,
 * where the pipe is written as the run itself (the TypeScript form that gives it the item).
 */
function mountCode(gen: Generator, s: Spec, level: Level): Code {
	const ref = s.pipe;
	const target =
		typeof ref === "string"
			? gen.imported("pipes", ref)
			: gen.inline(
					specAt(s, "pipe"),
					isMode(specAt(s, "pipe").mode) ?? level.mode,
				);
	const hasFrom = Object.hasOwn(s, "from");
	if (level.item && !hasFrom) return withPolicy(gen, target, s);
	const entry = hasFrom
		? templateCode(s.from, level.scope)
		: level.scope.whole("s");
	const mount = object([
		["pipe", target],
		["from", lambda(level, entry)],
	]);
	return withPolicy(gen, mount, s);
}

const isMode = (value: unknown): Mode | undefined =>
	value === "sync" || value === "async" ? value : undefined;

function strategyCode(gen: Generator, s: Spec, path: string, level: Level) {
	const source = typeof s.strategy === "string" ? s.strategy : "expression";
	const cases = Object.entries(specAt(s, "cases")).map(
		([name, node]): Entry => [
			name,
			nodeCode(gen, node, `${path}:${name}`, level),
		],
	);
	// Without otherwise, the key is typed as the union of the cases, so TypeScript does not ask for one.
	const keys = Object.hasOwn(s, "otherwise")
		? ""
		: `<${cases.map(([name]) => JSON.stringify(name)).join(" | ") || "never"}>`;
	const selector = `caseKey${keys}(${sourceCode(s.strategy, level.scope)}, ${JSON.stringify(source)}, ${JSON.stringify(path)})`;
	const entries: Entry[] = [
		["strategy", lambda(level, selector)],
		["cases", object(cases)],
	];
	if (Object.hasOwn(s, "otherwise"))
		entries.push([
			"otherwise",
			nodeCode(gen, s.otherwise, `${path}:otherwise`, level),
		]);
	return object(entries);
}

const POLICY = [
	"retry",
	"timeout",
	"capture",
	"codec",
	"snapshot",
	"undo",
	"settle",
];

/** { when, run }: the policy written on the when is the policy of its target, as fromJSON builds it. */
function whenCode(gen: Generator, s: Spec, path: string, level: Level) {
	const predicate = `Boolean(${sourceCode(s.when, level.scope)})`;
	const target = specAt(s, "run");
	const policy = POLICY.filter((key) => Object.hasOwn(s, key));
	const merged = Object.fromEntries([
		...Object.entries(target),
		...policy.map((key) => [key, s[key]]),
	]);
	const run = nodeCode(gen, merged, path, level);
	// { run, ...policy } as the target is written { when, run, ...policy }: the TypeScript form of the same node.
	const entries: readonly Entry[] =
		typeof run !== "string" &&
		run.kind === "object" &&
		run.entries[0]?.[0] === "run"
			? run.entries
			: [["run", run]];
	return object([["when", lambda(level, predicate)], ...entries]);
}

/**
 * Whether the TypeScript types of a map accept the run as written: a function, a pipe or { run, ...policy }.
 * Any other node (a mount with from, strategy, when, map, wait) runs the same but is written as never.
 */
function typedItem(run: unknown): boolean {
	if (!isSpec(run)) return false;
	if (Object.hasOwn(run, "use") || Object.hasOwn(run, "value")) return true;
	return Object.hasOwn(run, "pipe") && !Object.hasOwn(run, "from");
}

/** { map, run }: run is written for the level of an item ("$input" the item, "$parent" the state around). */
function mapCode(gen: Generator, s: Spec, path: string, level: Level) {
	const item: Level = { ...level, scope: itemScope(level.scope), item: true };
	const run = nodeCode(gen, s.run, `${path}/~`, item);
	const entries: Entry[] = [
		["map", lambda(level, sourceCode(s.map, level.scope))],
		["run", typedItem(s.run) ? run : cast(run, "never")],
	];
	if (s.concurrency !== undefined)
		entries.push(["concurrency", JSON.stringify(s.concurrency)]);
	if (s.settle === true) entries.push(["settle", "true"]);
	return object([...entries, ...policyEntries(gen, s)]);
}

function waitCode(gen: Generator, s: Spec, level: Level): Code {
	const body = specAt(s, "wait");
	const entries: Entry[] = [];
	if (Object.hasOwn(body, "data"))
		entries.push(["data", lambda(level, templateCode(body.data, level.scope))]);
	if (
		typeof body.validate === "string" &&
		!gen.has("functions", body.validate) &&
		gen.has("schemas", body.validate)
	)
		entries.push(["validate", gen.imported("schemas", body.validate)]);
	else if (typeof body.validate === "string") {
		const fn = gen.imported("functions", body.validate);
		entries.push(["validate", `(raw: any) => call(${fn}, raw, undefined)`]);
	}
	if (body.deadline !== undefined)
		entries.push(["deadline", JSON.stringify(body.deadline)]);
	return object([["wait", object(entries)]]);
}

/** { sleep: { for } } as it is; { sleep: { until } } with until as a lambda over the state. */
function sleepCode(s: Spec, level: Level): Code {
	const body = specAt(s, "sleep");
	if (body.until === undefined)
		return object([["sleep", object([["for", JSON.stringify(body.for)]])]]);
	const until = lambda(
		level,
		`(${sourceCode(body.until, level.scope)}) as number | Date`,
	);
	return object([["sleep", object([["until", until]])]]);
}

type Build = (gen: Generator, s: Spec, path: string, level: Level) => Code;

/** The code of each shape, in the order fromJSON tells them apart (a when has none of the others). */
const SHAPES: readonly (readonly [string, Build])[] = [
	["use", (gen, s, _path, level) => useCode(gen, s, level)],
	["pipe", (gen, s, _path, level) => mountCode(gen, s, level)],
	["strategy", strategyCode],
	["value", (gen, s, _path, level) => valueNode(gen, s, level)],
	["map", mapCode],
	["wait", (gen, s, _path, level) => waitCode(gen, s, level)],
	["sleep", (_gen, s, _path, level) => sleepCode(s, level)],
	["when", whenCode],
];

/** The node literal of a node spec at path. An opaque node (toJSON of a TypeScript function) has no code. */
export function nodeCode(
	gen: Generator,
	spec: unknown,
	path: string,
	level: Level,
): Code {
	if (!isSpec(spec))
		throw new TypeError(
			`@esteira/codegen: the node "${path}" is not an object`,
		);
	const shape = SHAPES.find(([key]) => Object.hasOwn(spec, key));
	if (shape === undefined)
		throw new TypeError(
			`@esteira/codegen: the node "${path}" has no code (${Object.hasOwn(spec, "opaque") ? "opaque" : "unknown shape"})`,
		);
	return shape[1](gen, spec, path, level);
}
