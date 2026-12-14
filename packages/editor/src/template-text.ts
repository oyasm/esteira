/**
 * The text form of a template (from, value, wait data): a path as it is ($user.id), anything else as JSON;
 * and the switch of a template value to an expression ({ $expr }) and back. Layer: editor
 */

/** What reading the text of a template gives. */
export type ReadTemplate =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly message: string };

const PATH = /^\$\S*$/;

/** The text a template field shows; "" for a missing template. */
export function templateText(value: unknown): string {
	if (value === undefined) return "";
	return typeof value === "string" && PATH.test(value)
		? value
		: JSON.stringify(value);
}

/** Reads a template: "" is no template, a bare $path is a path, anything else is JSON. */
export function readTemplate(text: string): ReadTemplate {
	const trimmed = text.trim();
	if (trimmed === "") return { ok: true, value: undefined };
	if (PATH.test(trimmed)) return { ok: true, value: trimmed };
	try {
		return { ok: true, value: JSON.parse(trimmed) };
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
		};
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isPath = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("$");

/** True for a { $expr } template: an expression computed when the node runs. */
export function isExprTemplate(value: unknown): value is { $expr: unknown } {
	return (
		isRecord(value) &&
		Object.hasOwn(value, "$expr") &&
		Object.keys(value).length === 1
	);
}

/** True for a template whose keys the editor lists one by one: an object that is not { $literal } or { $expr }. */
export function hasTemplateKeys(
	value: unknown,
): value is Record<string, unknown> {
	return (
		isRecord(value) &&
		!Object.hasOwn(value, "$literal") &&
		!isExprTemplate(value)
	);
}

/**
 * A template value as a { $expr } that gives the same value: a path or a scalar stays as it is, a $literal
 * stays, a list or an object (or a string that starts with "$" inside a $literal) becomes a $literal.
 */
export function toExprTemplate(value: unknown): { $expr: unknown } {
	if (isExprTemplate(value)) return value;
	if (value === undefined) return { $expr: null };
	if (isRecord(value) && Object.hasOwn(value, "$literal"))
		return { $expr: value };
	const scalar =
		value === null ||
		typeof value === "boolean" ||
		typeof value === "number" ||
		typeof value === "string";
	return { $expr: scalar ? value : { $literal: value } };
}

/**
 * A { $expr } back as a plain template, keeping what still fits: a path, a scalar or a $literal as it is,
 * an operator as the first path it reads (or null).
 */
export function fromExprTemplate(value: { $expr: unknown }): unknown {
	const expr = value.$expr;
	if (!isRecord(expr)) return expr;
	if (Object.hasOwn(expr, "$literal")) return expr;
	return firstPath(expr) ?? null;
}

function firstPath(value: unknown): string | undefined {
	if (isPath(value)) return value;
	if (Array.isArray(value)) {
		for (const item of value) {
			const found = firstPath(item);
			if (found !== undefined) return found;
		}
		return undefined;
	}
	if (!isRecord(value) || Object.hasOwn(value, "$literal")) return undefined;
	return firstPath(Object.values(value));
}
