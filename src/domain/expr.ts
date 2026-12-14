/**
 * Safe expressions: a JSON AST of paths, literals and operators, with a total evaluator (no eval, no
 * dependencies, never throws); the structural inspection lives in expr-inspect. Paths are resolved
 * through a function the caller gives, so the syntax of a path stays in the spec layer.
 * Layer: domain
 */

/** A path into the state, like "$total" or "$user.vip". */
export type ExprPath = `$${string}`;

type Pair = readonly [Expr, Expr];

/**
 * A JSON expression. A string that starts with "$" is a path into the state; any other string, number,
 * boolean and null stand for themselves; { $literal } is a value taken as it is (a string that starts
 * with "$", an array or an object). Every operator but coalesce gives a boolean: eq and ne compare by
 * deep equality, lt, lte, gt and gte only compare two numbers or two strings (anything else is false),
 * in tests an element of an array or a key of an object, and exists tests that a path is defined.
 * coalesce gives the value of its first operand that is neither undefined nor null: in a when it is
 * read as truthy or falsy, in a strategy it selects the case by its value. A path that is not in the
 * state is undefined; an expression never throws.
 * @example
 * const expr: Expr = { and: [{ gt: ["$total", 100] }, "$user.vip"] };
 * const label: Expr = { coalesce: ["$input.label", "$version.label", "untitled"] };
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
export type Expr =
	| ExprPath
	| null
	| boolean
	| number
	| string
	| {
			/** The value as it is, with no path or operator inside: for a string that starts with "$", an array or an object. */
			readonly $literal: unknown;
	  }
	| {
			/** True when both sides are equal (deep equality; different types are never equal). */
			readonly eq: Pair;
	  }
	| {
			/** True when the sides are not equal. */
			readonly ne: Pair;
	  }
	| {
			/** True when left < right; only for two numbers or two strings, otherwise false. */
			readonly lt: Pair;
	  }
	| {
			/** True when left <= right; only for two numbers or two strings, otherwise false. */
			readonly lte: Pair;
	  }
	| {
			/** True when left > right; only for two numbers or two strings, otherwise false. */
			readonly gt: Pair;
	  }
	| {
			/** True when left >= right; only for two numbers or two strings, otherwise false. */
			readonly gte: Pair;
	  }
	| {
			/** True when left is an element of the array right, or a key of the object right. */
			readonly in: Pair;
	  }
	| {
			/** True when every expression is truthy (true for an empty list). */
			readonly and: readonly Expr[];
	  }
	| {
			/** True when some expression is truthy (false for an empty list). */
			readonly or: readonly Expr[];
	  }
	| {
			/** True when the expression is falsy. */
			readonly not: Expr;
	  }
	| {
			/** True when the path is defined in the state (null counts as defined). */
			readonly exists: ExprPath;
	  }
	| {
			/**
			 * The value of the first expression that is neither undefined nor null, evaluated left to right and
			 * stopping there (false, 0 and "" are kept); undefined when there is none, or for an empty list.
			 */
			readonly coalesce: readonly Expr[];
	  };

/** Reads the value at a path ("$a.b"); undefined when it is not there. */
export type PathReader = (path: string) => unknown;

/** Deepest nesting of an expression. */
export const MAX_EXPR_DEPTH = 32;
/** Most nodes (every operator, operand and literal counts) of an expression. */
export const MAX_EXPR_NODES = 1000;
/** Deepest data that eq and in compare; deeper is not equal. */
const MAX_DATA_DEPTH = 64;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export const isPath = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("$");

function deepEqual(a: unknown, b: unknown, depth = 0): boolean {
	if (a === b) return true;
	if (depth > MAX_DATA_DEPTH || typeof a !== "object" || typeof b !== "object")
		return false;
	if (a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b))
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => deepEqual(item, b[index], depth + 1))
		);
	const left = Object.keys(a);
	return (
		left.length === Object.keys(b).length &&
		left.every(
			(key) =>
				Object.hasOwn(b, key) &&
				deepEqual(
					(a as Record<string, unknown>)[key],
					(b as Record<string, unknown>)[key],
					depth + 1,
				),
		)
	);
}

/** Ordering only exists between two numbers or two strings. */
function ordered(a: unknown, b: unknown, test: (diff: number) => boolean) {
	if (typeof a === "number" && typeof b === "number")
		return test(a < b ? -1 : a > b ? 1 : a === b ? 0 : Number.NaN);
	if (typeof a === "string" && typeof b === "string")
		return test(a < b ? -1 : a > b ? 1 : 0);
	return false;
}

function contains(item: unknown, collection: unknown): boolean {
	if (Array.isArray(collection))
		return collection.some((element) => deepEqual(item, element));
	if (isRecord(collection))
		return typeof item === "string" && Object.hasOwn(collection, item);
	return false;
}

type Operand = (expr: unknown) => unknown;
type Operator = (arg: unknown, value: Operand, read: PathReader) => unknown;

const pairOf = (arg: unknown): readonly [unknown, unknown] | undefined =>
	Array.isArray(arg) && arg.length === 2 ? [arg[0], arg[1]] : undefined;

/** A binary operator over the two evaluated operands; false when the pair is malformed. */
function binary(test: (a: unknown, b: unknown) => boolean): Operator {
	return (arg, value) => {
		const pair = pairOf(arg);
		return pair !== undefined && test(value(pair[0]), value(pair[1]));
	};
}

const OPERATORS: Readonly<Record<string, Operator>> = {
	$literal: (arg) => arg,
	eq: binary((a, b) => deepEqual(a, b)),
	ne: binary((a, b) => !deepEqual(a, b)),
	lt: binary((a, b) => ordered(a, b, (d) => d < 0)),
	lte: binary((a, b) => ordered(a, b, (d) => d <= 0)),
	gt: binary((a, b) => ordered(a, b, (d) => d > 0)),
	gte: binary((a, b) => ordered(a, b, (d) => d >= 0)),
	in: binary((a, b) => contains(a, b)),
	and: (arg, value) =>
		Array.isArray(arg) && arg.every((e) => Boolean(value(e))),
	or: (arg, value) => Array.isArray(arg) && arg.some((e) => Boolean(value(e))),
	not: (arg, value) => !value(arg),
	exists: (arg, _value, read) => isPath(arg) && read(arg) !== undefined,
	coalesce: (arg, value) => {
		if (!Array.isArray(arg)) return undefined;
		for (const operand of arg) {
			const result = value(operand);
			if (result !== undefined && result !== null) return result;
		}
		return undefined;
	},
};

function readSafely(read: PathReader, path: string): unknown {
	try {
		return read(path);
	} catch {
		return undefined;
	}
}

const isPrimitive = (value: unknown): boolean =>
	value === null ||
	typeof value === "string" ||
	typeof value === "number" ||
	typeof value === "boolean";

function evaluateAt(expr: unknown, read: PathReader, depth: number): unknown {
	if (depth > MAX_EXPR_DEPTH) return undefined;
	if (isPath(expr)) return readSafely(read, expr);
	if (!isRecord(expr)) return isPrimitive(expr) ? expr : undefined;
	const keys = Object.keys(expr);
	const key = keys[0] ?? "";
	const operator =
		keys.length === 1 && Object.hasOwn(OPERATORS, key)
			? OPERATORS[key]
			: undefined;
	if (operator === undefined) return undefined;
	return operator(
		expr[key],
		(operand) => evaluateAt(operand, read, depth + 1),
		read,
	);
}

/**
 * The value of an expression over the state, read through `read`. Total: a malformed expression, a missing
 * path or a comparison of different types gives undefined or false, never an exception.
 */
export function evaluate(expr: Expr, read: PathReader): unknown {
	return evaluateAt(expr, read, 0);
}
