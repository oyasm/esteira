/**
 * Templates and expressions of a spec as TypeScript: a template becomes the literal it builds, a path the read
 * of the state, and an expression the inline code of the same total evaluation (no eval at run time).
 * Layer: packages (codegen).
 */
import { type Code, list, object, print, valueCode } from "./print";
import type { Scope } from "./scope";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isPath = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("$");

/** "$a.b.0" read at scope. */
export function pathCode(path: string, scope: Scope): string {
	const [root = "", ...segments] = path.slice(1).split(".");
	return scope.ref(root, segments);
}

const isLiteral = (value: Record<string, unknown>): boolean =>
	Object.hasOwn(value, "$literal") && Object.keys(value).length === 1;

const isExpr = (value: Record<string, unknown>): boolean =>
	Object.hasOwn(value, "$expr") && Object.keys(value).length === 1;

/** The code of a template: what compileTemplate of @esteira/core/spec resolves it to; a { $expr } inline. */
export function templateCode(template: unknown, scope: Scope): Code {
	if (isPath(template)) return pathCode(template, scope);
	if (Array.isArray(template))
		return list(template.map((item) => templateCode(item, scope)));
	if (isRecord(template)) {
		if (isLiteral(template)) return valueCode(template.$literal);
		if (isExpr(template)) return exprCode(template.$expr, scope);
		return object(
			Object.entries(template).map(([key, value]) => [
				key,
				templateCode(value, scope),
			]),
		);
	}
	return valueCode(template);
}

type Operand = (expr: unknown) => string;
type Operator = (arg: unknown, operand: Operand, scope: Scope) => string;

const pair = (arg: unknown, operand: Operand): [string, string] => {
	const [left, right] = Array.isArray(arg) ? arg : [];
	return [operand(left), operand(right)];
};
const order =
	(test: string): Operator =>
	(arg, operand) => {
		const [a, b] = pair(arg, operand);
		return `(compare(${a}, ${b}) ${test})`;
	};
const each = (arg: unknown, operand: Operand): string[] =>
	(Array.isArray(arg) ? arg : []).map((e) => `Boolean(${operand(e)})`);

const OPERATORS: Readonly<Record<string, Operator>> = {
	$literal: (arg) => inlineValue(arg),
	eq: (arg, operand) => `deepEqual(${pair(arg, operand).join(", ")})`,
	ne: (arg, operand) => `!deepEqual(${pair(arg, operand).join(", ")})`,
	lt: order("< 0"),
	lte: order("<= 0"),
	gt: order("> 0"),
	gte: order(">= 0"),
	in: (arg, operand) => `contains(${pair(arg, operand).join(", ")})`,
	and: (arg, operand) => `(${["true", ...each(arg, operand)].join(" && ")})`,
	or: (arg, operand) => `(${["false", ...each(arg, operand)].join(" || ")})`,
	not: (arg, operand) => `!${operand(arg)}`,
	exists: (arg, _operand, scope) =>
		`(${isPath(arg) ? safePath(arg, scope) : "undefined"} !== undefined)`,
	coalesce: (arg, operand) => {
		const items = (Array.isArray(arg) ? arg : []).map(operand);
		return items.length === 0 ? "undefined" : `(${items.join(" ?? ")})`;
	},
};

const safePath = (path: string, scope: Scope): string =>
	`safely(() => ${pathCode(path, scope)})`;

/** A literal operand; an array outside $literal is no expression, so it evaluates to undefined. */
function inlineValue(value: unknown): string {
	return print(valueCode(value));
}

/**
 * The code of an expression, as evaluate of @esteira/core/spec computes it: a path read that never throws, eq and in
 * by deep equality, order only between two numbers or two strings, and, or and not over truthiness, coalesce
 * as `??` (the first operand neither undefined nor null). The
 * spec is validated, so every operator is known and within the limits.
 */
export function exprCode(expr: unknown, scope: Scope): string {
	if (isPath(expr)) return safePath(expr, scope);
	if (Array.isArray(expr)) return "undefined";
	if (!isRecord(expr)) return inlineValue(expr);
	const [key = ""] = Object.keys(expr);
	const operator = Object.hasOwn(OPERATORS, key) ? OPERATORS[key] : undefined;
	if (operator === undefined) return "undefined";
	return operator(expr[key], (operand) => exprCode(operand, scope), scope);
}

/** The code of a source of a when, strategy or map: a path is read as such, an expression evaluated. */
export function sourceCode(source: unknown, scope: Scope): string {
	return isPath(source) ? pathCode(source, scope) : exprCode(source, scope);
}
