/**
 * The local helpers a generated file may need: reading a path, calling a registered function, and the total
 * comparisons of expressions (the same semantics as the evaluator of @esteira/core/spec, written out so the
 * generated file needs nothing from esteira but pipe). Only the helpers the code calls are written.
 * Layer: packages (codegen).
 */

interface Helper {
	readonly name: string;
	readonly needs: readonly string[];
	readonly source: string;
}

const AT: Helper = {
	name: "at",
	needs: [],
	source: `/** Reads keys one by one; undefined as soon as a value on the way is null or undefined (a spec path). */
function at(value: unknown, ...keys: string[]): any {
	let found: any = value;
	for (const key of keys) {
		if (found === null || found === undefined) return undefined;
		found = found[key];
	}
	return found;
}`,
};

const CALL: Helper = {
	name: "call",
	needs: [],
	source: `/** Calls a registered function with a value and the ctx, whatever parameters it declares. */
function call<R>(fn: (value: any, ctx: any) => R, value: unknown, ctx: unknown): R {
	return fn(value, ctx);
}`,
};

const SAFELY: Helper = {
	name: "safely",
	needs: [],
	source: `/** A path read inside an expression: a read that throws is undefined. */
function safely(read: () => unknown): unknown {
	try {
		return read();
	} catch {
		return undefined;
	}
}`,
};

const DEEP_EQUAL: Helper = {
	name: "deepEqual",
	needs: [],
	source: `/** eq of an expression: strict deep equality, 64 levels at most. */
function deepEqual(a: unknown, b: unknown, depth = 0): boolean {
	if (a === b) return true;
	if (depth > 64 || typeof a !== "object" || typeof b !== "object") return false;
	if (a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b))
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => deepEqual(item, b[index], depth + 1))
		);
	const left: Record<string, unknown> = { ...a };
	const right: Record<string, unknown> = { ...b };
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => Object.hasOwn(b, key) && deepEqual(left[key], right[key], depth + 1))
	);
}`,
};

const COMPARE: Helper = {
	name: "compare",
	needs: [],
	source: `/** lt, lte, gt and gte of an expression: an order only between two numbers or two strings, else NaN. */
function compare(a: unknown, b: unknown): number {
	if (typeof a === "number" && typeof b === "number")
		return a < b ? -1 : a > b ? 1 : a === b ? 0 : Number.NaN;
	if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
	return Number.NaN;
}`,
};

const CONTAINS: Helper = {
	name: "contains",
	needs: ["deepEqual"],
	source: `/** in of an expression: an element of an array, or a key of an object. */
function contains(item: unknown, collection: unknown): boolean {
	if (Array.isArray(collection)) return collection.some((element) => deepEqual(item, element));
	if (typeof collection === "object" && collection !== null)
		return typeof item === "string" && Object.hasOwn(collection, item);
	return false;
}`,
};

const CASE_KEY: Helper = {
	name: "caseKey",
	needs: [],
	source: `/**
 * The case a strategy selector picks: its value as a string; an object, function, symbol or bigint throws.
 * K is the union of the cases when the strategy has no otherwise (a key with no case fails the run).
 */
function caseKey<K extends string = string>(value: unknown, source: string, path: string): K {
	const type = typeof value;
	if (value !== null && (type === "object" || type === "function" || type === "symbol" || type === "bigint"))
		throw new TypeError(
			'esteira: the selector "' + source + '" of "' + path + '" resolved to ' +
				(type === "object" ? "an object" : "a " + type) +
				"; it must resolve to a string, number, boolean, null or undefined",
		);
	return String(value) as K;
}`,
};

const UNSPLIT: Helper = {
	name: "unsplit",
	needs: [],
	source: `/** The state of a part of a split pipe as one level: what earlier parts carried, then what this part added. */
function unsplit(state: any): any {
	const { input: before, ...added } = state;
	const { "~parent": _parent, ...earlier } = before;
	return { ...earlier, ...added };
}`,
};

const HELPERS: readonly Helper[] = [
	AT,
	CALL,
	SAFELY,
	DEEP_EQUAL,
	COMPARE,
	CONTAINS,
	CASE_KEY,
	UNSPLIT,
];

/** The names of every helper: no import or const may take them. */
export const HELPER_NAMES: readonly string[] = HELPERS.map((h) => h.name);

const calls = (code: string, name: string): boolean =>
	new RegExp(`\\b${name}[<(]`).test(code);

/** The sources of the helpers code calls (and of the helpers they call), in a fixed order. */
export function helpersFor(code: string): string[] {
	const used = new Set(
		HELPERS.filter((h) => calls(code, h.name)).map((h) => h.name),
	);
	for (const helper of HELPERS)
		if (used.has(helper.name)) for (const need of helper.needs) used.add(need);
	return HELPERS.filter((h) => used.has(h.name)).map((h) => h.source);
}
