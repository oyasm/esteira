/**
 * A small model of generated code (text, object and array literals, arrow functions) and its printer, which
 * indents with tabs and keeps short literals on one line.
 * Layer: packages (codegen).
 */

/** A piece of generated code: text as it is, or a literal the printer lays out. */
export type Code = string | ObjectCode | ListCode | ArrowCode | CastCode;
/** One property of an object literal; the key SPREAD writes `...value`. */
export type Entry = readonly [key: string, value: Code];

export interface ObjectCode {
	readonly kind: "object";
	readonly entries: readonly Entry[];
}
export interface ListCode {
	readonly kind: "list";
	readonly items: readonly Code[];
}
export interface ArrowCode {
	readonly kind: "arrow";
	readonly params: string;
	readonly body: Code;
}

/** code as type: a node the TypeScript types do not describe where it is written. */
export interface CastCode {
	readonly kind: "cast";
	readonly code: Code;
	readonly type: string;
}

/** The key of an entry that spreads its value into the object (no JSON key holds a NUL). */
export const SPREAD = "\x00spread";

export const object = (entries: readonly Entry[]): ObjectCode => ({
	kind: "object",
	entries,
});
export const list = (items: readonly Code[]): ListCode => ({
	kind: "list",
	items,
});
export const arrow = (params: string, body: Code): ArrowCode => ({
	kind: "arrow",
	params,
	body,
});

export const cast = (code: Code, type: string): CastCode => ({
	kind: "cast",
	code,
	type,
});

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** Longest literal kept on one line. */
const WIDTH = 80;

/** A property key as written in an object literal; "__proto__" is computed, so it stays an own key. */
export function propertyKey(key: string): string {
	if (key === "__proto__") return '["__proto__"]';
	return IDENTIFIER.test(key) ? key : JSON.stringify(key);
}

/** A JSON value as code (the value of a $literal or a literal operand). */
export function valueCode(value: unknown): Code {
	if (Array.isArray(value)) return list(value.map(valueCode));
	if (typeof value === "object" && value !== null)
		return object(
			Object.entries(value).map(([key, item]) => [key, valueCode(item)]),
		);
	return value === undefined ? "undefined" : JSON.stringify(value);
}

const tabs = (depth: number): string => "\t".repeat(depth);

const returnsObject = (code: ArrowCode): boolean =>
	typeof code.body !== "string" && code.body.kind === "object";

function entryText(key: string, value: string): string {
	return key === SPREAD ? `...${value}` : `${propertyKey(key)}: ${value}`;
}

function arrowText(code: ArrowCode, body: string): string {
	return `${code.params} => ${returnsObject(code) ? `(${body})` : body}`;
}

/** Each part on one line, or undefined when one of them does not fit on one. */
function inlineAll(parts: readonly Code[]): string[] | undefined {
	const texts: string[] = [];
	for (const part of parts) {
		const text = inline(part);
		if (text === undefined) return undefined;
		texts.push(text);
	}
	return texts;
}

/** The code on one line, or undefined when a part of it does not fit on one. */
function inline(code: Code): string | undefined {
	if (typeof code === "string") return code.includes("\n") ? undefined : code;
	if (code.kind === "arrow") {
		const body = inline(code.body);
		return body === undefined ? undefined : arrowText(code, body);
	}
	if (code.kind === "cast") {
		const text = inline(code.code);
		return text === undefined ? undefined : `${text} as ${code.type}`;
	}
	if (code.kind === "list") {
		const items = inlineAll(code.items);
		return items && `[${items.join(", ")}]`;
	}
	const values = inlineAll(code.entries.map(([, value]) => value));
	if (values === undefined) return undefined;
	if (values.length === 0) return "{}";
	const parts = code.entries.map(([key], index) =>
		entryText(key, values[index] ?? ""),
	);
	return `{ ${parts.join(", ")} }`;
}

/** Prints code at an indentation depth (in tabs); the first line is not indented. */
export function print(code: Code, depth = 0): string {
	const flat = inline(code);
	if (flat !== undefined && flat.length + depth * 4 <= WIDTH) return flat;
	if (typeof code === "string") return code;
	if (code.kind === "arrow") return arrowText(code, print(code.body, depth));
	if (code.kind === "cast") return `${print(code.code, depth)} as ${code.type}`;
	const inner = tabs(depth + 1);
	const lines =
		code.kind === "list"
			? code.items.map((item) => `${inner}${print(item, depth + 1)},`)
			: code.entries.map(
					([key, value]) =>
						`${inner}${entryText(key, print(value, depth + 1))},`,
				);
	const [open, close] = code.kind === "list" ? ["[", "]"] : ["{", "}"];
	return `${open}\n${lines.join("\n")}\n${tabs(depth)}${close}`;
}
