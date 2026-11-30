/**
 * Definition by JSON (0.3). pipe.fromJSON(spec, registry) validates a spec and builds the pipe with the
 * public declaration (nodes as object literals): functions, pipes, codecs and retry conditions are
 * referenced by name in the registry; the selector of a strategy, the predicate of a when and the from of a
 * node are paths into the state ("$orders.method") or templates made of them. There is no expression
 * language. toJSON() gives the spec back; what it cannot express becomes an opaque node.
 * A pipe built from JSON has no static types: its entry, state and output are unknown.
 * Installs runtime.fromJSON and runtime.toJSON when imported.
 */

import { isPlainObject, setRef } from "./declare/nodes";
import { isPipe, pipe } from "./declare/pipe";
import type { CompiledNode, CompiledPipe, StepNode } from "./domain/node";
import { install } from "./runtime";
import type {
	Context,
	InlinePipeSpec,
	Mode,
	NodeSpec,
	OpaqueReason,
	OpaqueSpec,
	PipeSpec,
	Registry,
	SpecIssue,
	SpecPath,
	StageSpec,
	Template,
	UntypedPipe,
} from "./types";

/** A spec that cannot be loaded. issues lists every problem found, in spec order. */
export class InvalidSpec extends Error {
	override readonly name = "InvalidSpec";
	readonly issues: readonly SpecIssue[];
	constructor(issues: readonly SpecIssue[], pipe = "?") {
		const first = issues[0];
		const where = first
			? `${first.message} at ${first.pointer || "/"}${first.path ? ` (${first.path})` : ""}`
			: "no issue";
		const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
		super(`Invalid pipe spec "${pipe}": ${where}${more}`);
		this.issues = Object.freeze([...issues]);
	}
}

// ---------- paths and templates ----------

type State = Record<string, unknown>;
type Resolver = (state: State, ctx: Context<unknown> | undefined) => unknown;

const ROOT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SEGMENT = /^(?:[A-Za-z_][A-Za-z0-9_]*|0|[1-9][0-9]*)$/;
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

/** "$a.b.0" -> { root: "a", segments: ["b", "0"] }; undefined when malformed. */
export function parsePath(
	text: string,
): { root: string; segments: readonly string[] } | undefined {
	if (typeof text !== "string" || !text.startsWith("$")) return undefined;
	const [root, ...segments] = text.slice(1).split(".");
	if (root === undefined || !ROOT.test(root) || FORBIDDEN.has(root))
		return undefined;
	for (const segment of segments)
		if (!SEGMENT.test(segment) || FORBIDDEN.has(segment)) return undefined;
	return { root, segments };
}

function pathResolver(text: string): Resolver {
	const parsed = parsePath(text);
	if (!parsed) throw new TypeError(`esteira: invalid path "${text}"`);
	const { root, segments } = parsed;
	return (state, ctx) => {
		let value: unknown =
			root === "parent" ? ctx?.parent : (state as State)[root];
		for (const segment of segments) {
			if (value === null || value === undefined) return undefined;
			value = (value as Record<string, unknown>)[segment];
		}
		return value;
	};
}

const isLiteral = (value: unknown): value is { $literal: unknown } =>
	isPlainObject(value) &&
	Object.hasOwn(value, "$literal") &&
	Object.keys(value).length === 1;

/** Compiles a template into a resolver; paths are parsed once. */
export function compileTemplate(
	template: Template,
): (state: Record<string, unknown>, ctx?: Context<unknown>) => unknown {
	if (typeof template === "string") {
		if (template.startsWith("$")) return pathResolver(template);
		return () => template;
	}
	if (Array.isArray(template)) {
		const items = template.map((item) => compileTemplate(item as Template));
		return (state, ctx) => items.map((item) => item(state, ctx));
	}
	if (isLiteral(template)) {
		const value = template.$literal;
		return () => value;
	}
	if (isPlainObject(template)) {
		const entries = Object.entries(template).map(
			([key, value]) => [key, compileTemplate(value as Template)] as const,
		);
		return (state, ctx) =>
			Object.fromEntries(entries.map(([key, item]) => [key, item(state, ctx)]));
	}
	return () => template;
}

// ---------- validation ----------

type Code = SpecIssue["code"];
const KINDS = ["use", "pipe", "strategy", "when", "value", "opaque"] as const;
type Kind = (typeof KINDS)[number];
const POLICY = ["retry", "timeout", "capture", "codec", "snapshot"];
const ALLOWED: { readonly [K in Exclude<Kind, "opaque">]: readonly string[] } =
	{
		use: ["use", "from", ...POLICY],
		pipe: ["pipe", "from", ...POLICY],
		strategy: ["strategy", "cases", "otherwise"],
		when: ["when", "then"],
		value: ["value", "capture", "codec", "snapshot"],
	};
const STEP_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const RESERVED = new Set(["input", "parent", "parallel", ...FORBIDDEN]);
const CASE_FORBIDDEN = /[/:+()]/;

const escapeKey = (key: string) =>
	key.replaceAll("~", "~0").replaceAll("/", "~1");
const at = (pointer: string, key: string | number) =>
	`${pointer}/${escapeKey(String(key))}`;
const isCount = (n: unknown, min: number): n is number =>
	typeof n === "number" && Number.isInteger(n) && n >= min;
const own = (record: unknown, key: string): unknown =>
	isPlainObject(record) && Object.hasOwn(record, key) ? record[key] : undefined;
const hasOwnKey = (record: unknown, key: string): boolean =>
	isPlainObject(record) && Object.hasOwn(record, key);

class Checker {
	readonly issues: SpecIssue[] = [];
	constructor(readonly registry: Registry) {}

	issue(code: Code, pointer: string, message: string, path?: string): void {
		this.issues.push(
			path === undefined
				? { code, pointer, message }
				: { code, pointer, message, path },
		);
	}

	pipe(
		spec: unknown,
		pointer: string,
		prefix: string,
		enclosing: Mode | undefined,
	): void {
		if (!isPlainObject(spec)) {
			this.issue("invalid_shape", pointer, "a pipe spec must be an object");
			return;
		}
		for (const key of Object.keys(spec)) {
			if (key !== "name" && key !== "mode" && key !== "stages")
				this.issue(
					"invalid_shape",
					at(pointer, key),
					`unknown key "${key}" (a pipe spec has name, mode and stages)`,
				);
		}
		if (typeof spec.name !== "string" || spec.name === "")
			this.issue(
				"invalid_shape",
				at(pointer, "name"),
				"the pipe name must be a non-empty string",
			);
		let mode: Mode = enclosing ?? "async";
		if (spec.mode !== undefined) {
			if (spec.mode !== "async" && spec.mode !== "sync") {
				this.issue(
					"invalid_shape",
					at(pointer, "mode"),
					'mode must be "async" or "sync"',
				);
			} else {
				mode = spec.mode;
				if (enclosing === "sync" && mode === "async")
					this.issue(
						"mode_mismatch",
						at(pointer, "mode"),
						"an async pipe cannot be mounted in a sync pipe",
						prefix.slice(0, -1),
					);
			}
		}
		const stages = spec.stages;
		if (!Array.isArray(stages) || stages.length === 0) {
			this.issue(
				"invalid_shape",
				at(pointer, "stages"),
				"stages must be a non-empty array",
			);
			return;
		}
		const avail = new Set(["input", "parent"]);
		const seen = new Set<string>();
		const claim = (name: string, p: string): boolean => {
			const path = `${prefix}${name}`;
			if (RESERVED.has(name)) {
				this.issue("reserved_name", p, `"${name}" is a reserved name`, path);
				return false;
			}
			if (!STEP_NAME.test(name)) {
				this.issue(
					"invalid_name",
					p,
					`the step name "${name}" must match [A-Za-z_][A-Za-z0-9_-]*`,
					path,
				);
				return false;
			}
			if (seen.has(name)) {
				this.issue(
					"duplicate_key",
					p,
					`the step name "${name}" is already used`,
					path,
				);
				return false;
			}
			seen.add(name);
			return true;
		};
		stages.forEach((stage: unknown, index: number) => {
			const sp = at(at(pointer, "stages"), index);
			if (!isPlainObject(stage)) {
				this.issue(
					"invalid_shape",
					sp,
					"a stage is an object with one key, or { parallel, concurrency? }",
				);
				return;
			}
			if (Object.hasOwn(stage, "parallel")) {
				for (const key of Object.keys(stage)) {
					if (key !== "parallel" && key !== "concurrency")
						this.issue(
							"invalid_shape",
							at(sp, key),
							`a parallel stage accepts only parallel and concurrency (found "${key}")`,
						);
				}
				if (stage.concurrency !== undefined) {
					if (mode === "sync")
						this.issue(
							"invalid_policy",
							at(sp, "concurrency"),
							"a sync pipe runs branches in order: concurrency is not accepted",
						);
					else if (!isCount(stage.concurrency, 1))
						this.issue(
							"invalid_policy",
							at(sp, "concurrency"),
							"concurrency must be an integer > 0",
						);
				}
				const branches = stage.parallel;
				if (!isPlainObject(branches) || Object.keys(branches).length === 0) {
					this.issue(
						"invalid_shape",
						at(sp, "parallel"),
						"a parallel stage needs at least one branch",
					);
					return;
				}
				const before = new Set(avail);
				for (const [name, node] of Object.entries(branches)) {
					const bp = at(at(sp, "parallel"), name);
					if (claim(name, bp))
						this.node(node, bp, `${prefix}${name}`, before, mode);
					avail.add(name);
				}
				return;
			}
			const keys = Object.keys(stage);
			if (keys.length !== 1) {
				this.issue(
					"invalid_shape",
					sp,
					keys.length === 0
						? "a stage needs exactly one key"
						: `a stage needs exactly one key (found ${keys.join(", ")}); use { parallel: {...} } for several`,
				);
				return;
			}
			const name = keys[0] as string;
			const np = at(sp, name);
			if (claim(name, np))
				this.node(stage[name], np, `${prefix}${name}`, avail, mode);
			avail.add(name);
		});
	}

	node(
		node: unknown,
		pointer: string,
		path: string,
		avail: ReadonlySet<string>,
		mode: Mode,
	): void {
		if (!isPlainObject(node)) {
			this.issue("invalid_shape", pointer, "a node must be an object", path);
			return;
		}
		const kinds = KINDS.filter((kind) => Object.hasOwn(node, kind));
		if (kinds.includes("opaque")) {
			this.issue(
				"opaque_node",
				at(pointer, "opaque"),
				"an opaque node comes from toJSON() and cannot be loaded",
				path,
			);
			return;
		}
		if (kinds.length !== 1) {
			this.issue(
				"invalid_shape",
				pointer,
				kinds.length === 0
					? "a node needs one of the keys use, pipe, strategy, when or value"
					: `a node has only one of the keys use, pipe, strategy, when and value (found ${kinds.join(", ")})`,
				path,
			);
			return;
		}
		const kind = kinds[0] as Exclude<Kind, "opaque">;
		const allowed = ALLOWED[kind];
		for (const key of Object.keys(node)) {
			if (allowed.includes(key)) continue;
			if (POLICY.includes(key))
				this.issue(
					"invalid_policy",
					at(pointer, key),
					`${key} is not accepted on a ${kind} node`,
					path,
				);
			else
				this.issue(
					"invalid_shape",
					at(pointer, key),
					`unknown key "${key}" (a ${kind} node accepts ${allowed.join(", ")})`,
					path,
				);
		}
		const registry = this.registry;
		switch (kind) {
			case "use": {
				const name = node.use;
				if (typeof name !== "string") {
					this.issue(
						"invalid_shape",
						at(pointer, "use"),
						"use must be the name of a registered function",
						path,
					);
				} else if (!hasOwnKey(registry.functions, name)) {
					this.issue(
						"unknown_function",
						at(pointer, "use"),
						`no function "${name}" in registry.functions`,
						path,
					);
				} else if (typeof own(registry.functions, name) !== "function") {
					this.issue(
						"invalid_registry",
						at("/registry/functions", name),
						`registry.functions["${name}"] is not a function`,
						path,
					);
				}
				if (Object.hasOwn(node, "from"))
					this.template(node.from, at(pointer, "from"), path, avail);
				break;
			}
			case "pipe": {
				const ref = node.pipe;
				if (typeof ref === "string") {
					const found = own(registry.pipes, ref);
					if (!hasOwnKey(registry.pipes, ref))
						this.issue(
							"unknown_pipe",
							at(pointer, "pipe"),
							`no pipe "${ref}" in registry.pipes`,
							path,
						);
					else if (!isPipe(found))
						this.issue(
							"invalid_registry",
							at("/registry/pipes", ref),
							`registry.pipes["${ref}"] is not a pipe`,
							path,
						);
					else if (mode === "sync" && found.mode === "async")
						this.issue(
							"mode_mismatch",
							at(pointer, "pipe"),
							`the async pipe "${ref}" cannot be mounted in a sync pipe`,
							path,
						);
				} else if (isPlainObject(ref)) {
					this.pipe(ref, at(pointer, "pipe"), `${path}/`, mode);
				} else {
					this.issue(
						"invalid_shape",
						at(pointer, "pipe"),
						"pipe must be the name of a registered pipe or an inline pipe spec",
						path,
					);
				}
				if (Object.hasOwn(node, "from"))
					this.template(node.from, at(pointer, "from"), path, avail);
				break;
			}
			case "strategy": {
				this.path(node.strategy, at(pointer, "strategy"), path, avail);
				const cases = node.cases;
				if (!isPlainObject(cases) || Object.keys(cases).length === 0) {
					this.issue(
						"invalid_shape",
						at(pointer, "cases"),
						"a strategy needs at least one case",
						path,
					);
				} else {
					for (const [name, value] of Object.entries(cases)) {
						const cp = at(at(pointer, "cases"), name);
						const casePath = `${path}:${name}`;
						if (
							name === "" ||
							CASE_FORBIDDEN.test(name) ||
							name.startsWith("$") ||
							name.startsWith("~") ||
							FORBIDDEN.has(name)
						) {
							this.issue(
								"invalid_name",
								cp,
								`the case name "${name}" cannot be empty, contain / : + ( ) nor start with $ or ~`,
								casePath,
							);
							continue;
						}
						this.node(value, cp, casePath, avail, mode);
					}
				}
				if (Object.hasOwn(node, "otherwise")) {
					if (hasOwnKey(cases, "otherwise"))
						this.issue(
							"invalid_shape",
							at(pointer, "otherwise"),
							'a case named "otherwise" cannot be used with otherwise',
							path,
						);
					this.node(
						node.otherwise,
						at(pointer, "otherwise"),
						`${path}:otherwise`,
						avail,
						mode,
					);
				}
				break;
			}
			case "when": {
				this.path(node.when, at(pointer, "when"), path, avail);
				if (!Object.hasOwn(node, "then"))
					this.issue("invalid_shape", pointer, "when needs then", path);
				else this.node(node.then, at(pointer, "then"), path, avail, mode);
				break;
			}
			case "value":
				this.template(node.value, at(pointer, "value"), path, avail);
				break;
		}
		this.policy(node, pointer, path, mode);
	}

	policy(
		node: Record<string, unknown>,
		pointer: string,
		path: string,
		mode: Mode,
	): void {
		const bad = (key: string, message: string) =>
			this.issue("invalid_policy", at(pointer, key), message, path);
		const registry = this.registry;
		if (node.retry !== undefined) {
			const retry = node.retry;
			if (!isPlainObject(retry))
				bad("retry", "retry must be { times, delay?, when? }");
			else {
				const rp = at(pointer, "retry");
				for (const key of Object.keys(retry)) {
					if (key !== "times" && key !== "delay" && key !== "when")
						this.issue(
							"invalid_policy",
							at(rp, key),
							`unknown retry key "${key}"`,
							path,
						);
				}
				if (!isCount(retry.times, 0))
					this.issue(
						"invalid_policy",
						at(rp, "times"),
						"retry.times must be an integer >= 0",
						path,
					);
				if (retry.delay !== undefined) {
					if (mode === "sync")
						this.issue(
							"invalid_policy",
							at(rp, "delay"),
							"a sync pipe retries at once: retry.delay is not accepted",
							path,
						);
					else if (!isCount(retry.delay, 1))
						this.issue(
							"invalid_policy",
							at(rp, "delay"),
							"retry.delay must be an integer > 0",
							path,
						);
				}
				if (retry.when !== undefined) {
					const name = retry.when;
					if (typeof name !== "string")
						this.issue(
							"invalid_policy",
							at(rp, "when"),
							"retry.when must be the name of a function in registry.retryWhen",
							path,
						);
					else if (!hasOwnKey(registry.retryWhen, name))
						this.issue(
							"unknown_retry_when",
							at(rp, "when"),
							`no function "${name}" in registry.retryWhen`,
							path,
						);
					else if (typeof own(registry.retryWhen, name) !== "function")
						this.issue(
							"invalid_registry",
							at("/registry/retryWhen", name),
							`registry.retryWhen["${name}"] is not a function`,
							path,
						);
				}
			}
		}
		if (node.timeout !== undefined) {
			if (mode === "sync") bad("timeout", "a sync pipe has no timeout");
			else if (!isCount(node.timeout, 1))
				bad("timeout", "timeout must be an integer > 0");
		}
		if (node.capture !== undefined && node.capture !== false)
			bad("capture", "capture accepts only false");
		if (node.snapshot !== undefined && node.snapshot !== false)
			bad("snapshot", "snapshot accepts only false");
		if (node.codec !== undefined) {
			const name = node.codec;
			const found = own(registry.codecs, name as string) as
				| { encode?: unknown; decode?: unknown }
				| undefined;
			if (typeof name !== "string")
				bad("codec", "codec must be the name of a codec in registry.codecs");
			else if (!hasOwnKey(registry.codecs, name))
				this.issue(
					"unknown_codec",
					at(pointer, "codec"),
					`no codec "${name}" in registry.codecs`,
					path,
				);
			else if (
				typeof found !== "object" ||
				found === null ||
				typeof found.encode !== "function" ||
				typeof found.decode !== "function"
			)
				this.issue(
					"invalid_registry",
					at("/registry/codecs", name),
					`registry.codecs["${name}"] needs encode and decode functions`,
					path,
				);
		}
	}

	path(
		value: unknown,
		pointer: string,
		path: string,
		avail: ReadonlySet<string>,
	): void {
		if (typeof value !== "string" || !value.startsWith("$")) {
			this.issue(
				"invalid_path",
				pointer,
				"expected a path into the state, like $step.key",
				path,
			);
			return;
		}
		const parsed = parsePath(value);
		if (!parsed) {
			this.issue(
				"invalid_path",
				pointer,
				`"${value}" is not a valid path ($root.key.0; no __proto__, constructor, prototype)`,
				path,
			);
			return;
		}
		if (!avail.has(parsed.root)) {
			this.issue(
				"unknown_path",
				pointer,
				`"${value}" reads "${parsed.root}", which is not available here (available: ${[...avail].join(", ")})`,
				path,
			);
		}
	}

	template(
		value: unknown,
		pointer: string,
		path: string,
		avail: ReadonlySet<string>,
	): void {
		if (typeof value === "string") {
			if (value.startsWith("$")) this.path(value, pointer, path, avail);
			return;
		}
		if (
			value === null ||
			typeof value === "boolean" ||
			(typeof value === "number" && Number.isFinite(value))
		)
			return;
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				this.template(item, at(pointer, index), path, avail);
			});
			return;
		}
		if (isPlainObject(value)) {
			if (Object.hasOwn(value, "$literal")) {
				if (Object.keys(value).length !== 1)
					this.issue(
						"invalid_shape",
						pointer,
						"{ $literal } cannot have other keys",
						path,
					);
				return;
			}
			for (const [key, item] of Object.entries(value)) {
				if (key.startsWith("$"))
					this.issue(
						"invalid_shape",
						at(pointer, key),
						`template keys cannot start with $ ("${key}"); use { "$literal": ... } for literal values`,
						path,
					);
				else this.template(item, at(pointer, key), path, avail);
			}
			return;
		}
		this.issue("invalid_shape", pointer, "a template must be JSON", path);
	}
}

/** Every issue of spec against registry, in spec order, without building anything. */
export function validateSpec(spec: unknown, registry: Registry): SpecIssue[] {
	const checker = new Checker(isPlainObject(registry) ? registry : {});
	if (registry !== undefined && !isPlainObject(registry))
		checker.issue(
			"invalid_registry",
			"/registry",
			"the registry must be an object",
		);
	checker.pipe(spec, "", "", undefined);
	return checker.issues;
}

// ---------- construction ----------

/** What a function generated from a spec stands for (for toJSON). */
type Tag =
	| { kind: "use"; name: string; from?: Template }
	| { kind: "value"; value: Template }
	| { kind: "select"; pipe: string | InlinePipeSpec; from?: Template }
	| { kind: "selector"; path: SpecPath }
	| { kind: "predicate"; path: SpecPath }
	| { kind: "codec"; name: string }
	| { kind: "retryWhen"; name: string };

// biome-ignore lint/complexity/noBannedTypes: tags are keyed by function identity
const tags = new WeakMap<Function, Tag>();

function tagged<F extends (...args: never[]) => unknown>(fn: F, tag: Tag): F {
	tags.set(fn, tag);
	return fn;
}

/**
 * The ctx of generated functions is optional (a default value), so their length is 1 and they do not make
 * the executor record a trail; the executor passes a ctx anyway, which $parent reads.
 */
const NO_CTX: Context<unknown> | undefined = undefined;

type Declare = (name: string) => (...stages: unknown[]) => UntypedPipe;

class Builder {
	constructor(readonly registry: Registry) {}

	pipe(spec: PipeSpec | InlinePipeSpec, mode: Mode): UntypedPipe {
		const declare = (mode === "sync" ? pipe.sync : pipe) as unknown as Declare;
		return declare(spec.name)(
			...spec.stages.map((stage) => this.stage(stage, mode)),
		);
	}

	stage(stage: StageSpec, mode: Mode): unknown {
		if (Object.hasOwn(stage, "parallel")) {
			const { parallel, concurrency } = stage as {
				parallel: Record<string, NodeSpec>;
				concurrency?: number;
			};
			return {
				parallel: Object.fromEntries(
					Object.entries(parallel).map(([name, node]) => [
						name,
						this.node(node, name, mode),
					]),
				),
				...(concurrency !== undefined ? { concurrency } : {}),
			};
		}
		const [name, node] = Object.entries(stage)[0] as [string, NodeSpec];
		return Object.fromEntries([[name, this.node(node, name, mode)]]);
	}

	node(spec: NodeSpec, path: string, mode: Mode): unknown {
		const s = spec as Record<string, unknown>;
		const registry = this.registry;
		if (typeof s.use === "string") {
			const name = s.use;
			const fn = (
				registry.functions as Record<
					string,
					(v: unknown, c: unknown) => unknown
				>
			)[name] as (value: unknown, ctx: unknown) => unknown;
			const hasFrom = Object.hasOwn(s, "from");
			const from = hasFrom ? compileTemplate(s.from as Template) : undefined;
			const step =
				fn.length >= 2
					? (state: State, ctx: Context<unknown>) =>
							fn(from ? from(state, ctx) : state, ctx)
					: (state: State, ctx = NO_CTX) =>
							fn(from ? from(state, ctx) : state, ctx);
			tagged(
				step,
				hasFrom
					? { kind: "use", name, from: s.from as Template }
					: { kind: "use", name },
			);
			return setRef(this.policy(step, s) as object, name);
		}
		if (Object.hasOwn(s, "value")) {
			const resolve = compileTemplate(s.value as Template);
			const step = tagged((state: State, ctx = NO_CTX) => resolve(state, ctx), {
				kind: "value",
				value: s.value as Template,
			});
			return this.policy(step, s);
		}
		if (Object.hasOwn(s, "pipe")) {
			const ref = s.pipe as string | InlinePipeSpec;
			const target =
				typeof ref === "string"
					? (registry.pipes as Record<string, UntypedPipe>)[ref]
					: this.pipe(ref, ref.mode ?? mode);
			const hasFrom = Object.hasOwn(s, "from");
			const from = hasFrom ? compileTemplate(s.from as Template) : undefined;
			const select = tagged(
				from
					? (state: State, ctx = NO_CTX) => from(state, ctx)
					: (state: State) => state,
				hasFrom
					? { kind: "select", pipe: ref, from: s.from as Template }
					: { kind: "select", pipe: ref },
			);
			const mount = this.policy({ pipe: target, from: select }, s) as object;
			return typeof ref === "string" ? setRef(mount, ref) : mount;
		}
		if (typeof s.strategy === "string") {
			const text = s.strategy as SpecPath;
			const resolve = pathResolver(text);
			const selector = tagged(
				(state: State, ctx = NO_CTX) => {
					const value = resolve(state, ctx);
					const type = typeof value;
					if (
						value !== null &&
						(type === "object" ||
							type === "function" ||
							type === "symbol" ||
							type === "bigint")
					) {
						throw new TypeError(
							`esteira: the selector "${text}" of "${path}" resolved to ${type === "object" ? "an object" : `a ${type}`}; it must resolve to a string, number, boolean, null or undefined`,
						);
					}
					return String(value);
				},
				{ kind: "selector", path: text },
			);
			const cases = s.cases as Record<string, NodeSpec>;
			return {
				strategy: selector,
				cases: Object.fromEntries(
					Object.entries(cases).map(([name, node]) => [
						name,
						this.node(node, `${path}:${name}`, mode),
					]),
				),
				...(Object.hasOwn(s, "otherwise")
					? {
							otherwise: this.node(
								s.otherwise as NodeSpec,
								`${path}:otherwise`,
								mode,
							),
						}
					: {}),
			};
		}
		const text = s.when as SpecPath;
		const resolve = pathResolver(text);
		return {
			when: tagged(
				(state: State, ctx = NO_CTX) => Boolean(resolve(state, ctx)),
				{
					kind: "predicate",
					path: text,
				},
			),
			then: this.node(s.then as NodeSpec, path, mode),
		};
	}

	/** Wraps target in { run, ...policy } when the spec node has policy keys. */
	policy(target: unknown, s: Record<string, unknown>): unknown {
		const registry = this.registry;
		const policy: Record<string, unknown> = {};
		const retry = s.retry as
			| { times: number; delay?: number; when?: string }
			| undefined;
		if (retry) {
			const name = retry.when;
			const when =
				name === undefined
					? undefined
					: tagged(
							(error: unknown) =>
								(registry.retryWhen as Record<string, (e: unknown) => boolean>)[
									name
								]?.(error) === true,
							{ kind: "retryWhen", name },
						);
			policy.retry = {
				times: retry.times,
				...(retry.delay !== undefined ? { delay: retry.delay } : {}),
				...(when ? { when } : {}),
			};
		}
		if (s.timeout !== undefined) policy.timeout = s.timeout;
		if (s.capture === false) policy.capture = false;
		if (typeof s.codec === "string") {
			const name = s.codec;
			const codec = (
				registry.codecs as Record<
					string,
					{ encode(v: unknown): unknown; decode(v: unknown): unknown }
				>
			)[name] as {
				encode(v: unknown): unknown;
				decode(v: unknown): unknown;
			};
			policy.encode = tagged((value: unknown) => codec.encode(value), {
				kind: "codec",
				name,
			});
			policy.decode = tagged((data: unknown) => codec.decode(data), {
				kind: "codec",
				name,
			});
		}
		if (s.snapshot === false) policy.snapshot = false;
		return Object.keys(policy).length > 0 ? { run: target, ...policy } : target;
	}
}

/** runtime.fromJSON: validates spec against registry (throws InvalidSpec) and builds the pipe. */
export function fromJSON(spec: unknown, registry: Registry): UntypedPipe {
	const issues = validateSpec(spec, registry);
	if (issues.length > 0) {
		const name =
			isPlainObject(spec) && typeof spec.name === "string" ? spec.name : "?";
		throw new InvalidSpec(issues, name);
	}
	const s = spec as PipeSpec;
	return new Builder(registry ?? {}).pipe(s, s.mode ?? "async");
}

// ---------- toJSON ----------

const opaque = (node: CompiledNode, reason: OpaqueReason): OpaqueSpec => ({
	opaque: node.kind,
	path: node.path,
	reason,
});

function stagesOf(nodes: readonly CompiledNode[]): StageSpec[] {
	return nodes.map((node): StageSpec => {
		if (node.kind !== "parallel")
			return Object.fromEntries([[node.name, nodeOf(node)]]);
		return {
			parallel: Object.fromEntries(
				(node.stages ?? []).map((branch) => [branch.name, nodeOf(branch)]),
			),
			...(node.concurrency !== undefined
				? { concurrency: node.concurrency }
				: {}),
		};
	});
}

function nodeOf(node: CompiledNode): NodeSpec {
	switch (node.kind) {
		case "step": {
			let base: NodeSpec;
			if (node.fn) {
				const tag = tags.get(node.fn);
				if (tag?.kind === "use")
					base =
						tag.from !== undefined
							? { use: tag.name, from: tag.from }
							: { use: tag.name };
				else if (tag?.kind === "value") base = { value: tag.value };
				else return opaque(node, "function");
			} else if (node.target) {
				base = nodeOf(node.target);
				if ("opaque" in base && base.opaque !== undefined) return base;
			} else return opaque(node, "function");
			return withPolicy(node, base);
		}
		case "pipe": {
			if (node.select === undefined) {
				return {
					pipe: {
						name: node.pipe ?? node.name,
						mode: node.mode,
						stages: stagesOf(node.stages ?? []),
					},
				};
			}
			const tag = tags.get(node.select);
			if (tag?.kind !== "select") return opaque(node, "from");
			const ref: string | InlinePipeSpec =
				typeof tag.pipe === "string"
					? tag.pipe
					: {
							name: node.pipe ?? tag.pipe.name,
							...(tag.pipe.mode !== undefined ? { mode: tag.pipe.mode } : {}),
							stages: stagesOf(node.stages ?? []),
						};
			return tag.from !== undefined
				? { pipe: ref, from: tag.from }
				: { pipe: ref };
		}
		case "strategy": {
			const tag = node.selector ? tags.get(node.selector) : undefined;
			if (tag?.kind !== "selector") return opaque(node, "selector");
			return {
				strategy: tag.path,
				cases: Object.fromEntries(
					Object.entries(node.cases ?? {}).map(([name, c]) => [
						name,
						nodeOf(c),
					]),
				),
				...(node.otherwise ? { otherwise: nodeOf(node.otherwise) } : {}),
			};
		}
		case "when": {
			const tag = node.predicate ? tags.get(node.predicate) : undefined;
			if (tag?.kind !== "predicate") return opaque(node, "predicate");
			return { when: tag.path, then: nodeOf(node.target) };
		}
		default:
			return opaque(node, "function");
	}
}

/** Adds the policy of a step to the spec of its target; a policy JSON cannot express makes the node opaque. */
function withPolicy(node: StepNode, base: NodeSpec): NodeSpec {
	const options = node.options;
	if (!options) return base;
	const out: Record<string, unknown> = { ...base };
	if (options.retry) {
		const { times, delay, when } = options.retry;
		if (typeof delay === "function") return opaque(node, "retry.delay");
		let whenName: string | undefined;
		if (when !== undefined) {
			const tag = tags.get(when);
			if (tag?.kind !== "retryWhen") return opaque(node, "retry.when");
			whenName = tag.name;
		}
		out.retry = {
			times,
			...(delay !== undefined ? { delay } : {}),
			...(whenName !== undefined ? { when: whenName } : {}),
		};
	}
	if (options.timeout !== undefined) out.timeout = options.timeout;
	if (options.capture !== undefined) {
		if (options.capture !== false) return opaque(node, "capture");
		out.capture = false;
	}
	if (options.encode || options.decode) {
		const tag = options.encode ? tags.get(options.encode) : undefined;
		if (tag?.kind !== "codec") return opaque(node, "codec");
		out.codec = tag.name;
	}
	if (options.snapshot === false) out.snapshot = false;
	if ("value" in out && (out.retry !== undefined || out.timeout !== undefined))
		return opaque(node, "function");
	return out as NodeSpec;
}

/**
 * runtime.toJSON: the spec of a compiled pipe, always with mode. Never throws: a node that is not a
 * registered reference (a TypeScript function, selector, predicate or from, an unregistered codec, a
 * retry delay or condition given as a function, capture as a function) becomes { opaque, path, reason }.
 * The round trip holds for names of the JSON grammar; a step named "parallel" or "a.b" does not make it.
 */
export function toJSON(pipe: CompiledPipe): PipeSpec {
	return {
		name: pipe.name,
		mode: pipe.mode,
		stages: stagesOf(pipe.root.stages ?? []),
	};
}

install({ fromJSON, toJSON });
