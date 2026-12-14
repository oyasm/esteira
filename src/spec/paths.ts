/**
 * Paths into the state ("$a.b.0"): parsing, resolvers and the compiled templates of a spec.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import { type Expr, evaluate } from "../domain/expr";
import { inspectExpr } from "../domain/expr-inspect";
import type { Context, Template } from "../types";

export type State = Record<string, unknown>;
export type Resolver = (
	state: State,
	ctx: Context<unknown> | undefined,
) => unknown;

const ROOT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SEGMENT = /^(?:[A-Za-z_][A-Za-z0-9_]*|0|[1-9][0-9]*)$/;
export const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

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

export function pathResolver(text: string): Resolver {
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

const isExpr = (value: unknown): value is { $expr: Expr } =>
	isPlainObject(value) &&
	Object.hasOwn(value, "$expr") &&
	Object.keys(value).length === 1;

/**
 * A resolver for a path ("$a.b") or an already validated expression: the paths of an expression are parsed
 * once, and evaluation is the total evaluator of the domain.
 */
export function compileSource(source: string | Expr): Resolver {
	if (typeof source === "string") return pathResolver(source);
	const resolvers = new Map<string, Resolver>(
		inspectExpr(source).paths.map(({ path }) => [path, pathResolver(path)]),
	);
	return (state, ctx) =>
		evaluate(source, (path) => resolvers.get(path)?.(state, ctx));
}

/** Compiles a template into a resolver; paths and expressions are parsed once. */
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
	if (isExpr(template)) return compileSource(template.$expr);
	if (isPlainObject(template)) {
		const entries = Object.entries(template).map(
			([key, value]) => [key, compileTemplate(value as Template)] as const,
		);
		return (state, ctx) =>
			Object.fromEntries(entries.map(([key, item]) => [key, item(state, ctx)]));
	}
	return () => template;
}
