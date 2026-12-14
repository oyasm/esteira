/**
 * The model of the expression builder: which operator an expression node is, its operands, and the node
 * another operator makes of it (operands kept where they fit). Layer: editor
 */
import { isRecord } from "@esteira/ui-model";

/** What a node of the builder can be: a path, a literal value or one operator of Expr. */
export type ExprOp =
	| "path"
	| "literal"
	| "eq"
	| "ne"
	| "lt"
	| "lte"
	| "gt"
	| "gte"
	| "in"
	| "and"
	| "or"
	| "not"
	| "exists"
	| "coalesce";

/** The operators in the order the builder lists them, with what each one reads as. */
export const EXPR_OPS: readonly {
	readonly op: ExprOp;
	readonly label: string;
}[] = [
	{ op: "path", label: "$path" },
	{ op: "literal", label: "value" },
	{ op: "eq", label: "==" },
	{ op: "ne", label: "!=" },
	{ op: "lt", label: "<" },
	{ op: "lte", label: "<=" },
	{ op: "gt", label: ">" },
	{ op: "gte", label: ">=" },
	{ op: "in", label: "in" },
	{ op: "and", label: "and" },
	{ op: "or", label: "or" },
	{ op: "not", label: "not" },
	{ op: "exists", label: "exists" },
	{ op: "coalesce", label: "??" },
];

const BINARY: ReadonlySet<ExprOp> = new Set([
	"eq",
	"ne",
	"lt",
	"lte",
	"gt",
	"gte",
	"in",
]);

/** True for the operators that compare two operands. */
export const isBinary = (op: ExprOp): boolean => BINARY.has(op);

const isPath = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("$");

function isOp(key: string): key is ExprOp {
	return EXPR_OPS.some((entry) => entry.op === key && key !== "path");
}

/** The operator of a node; a record whose one key is not an operator is a literal. */
export function opOf(value: unknown): ExprOp {
	if (isPath(value)) return "path";
	if (!isRecord(value)) return "literal";
	const keys = Object.keys(value);
	const [key] = keys;
	return keys.length === 1 && key !== undefined && isOp(key) ? key : "literal";
}

/** True for the operators that take a list of operands (and, or, coalesce). */
export const isList = (op: ExprOp): boolean =>
	op === "and" || op === "or" || op === "coalesce";

/** The operands of a node: the pair of a comparison, the list of and/or/coalesce, the one of not and exists. */
export function operandsOf(value: unknown): unknown[] {
	if (!isRecord(value)) return [];
	const op = opOf(value);
	if (op === "literal" || op === "path") return [];
	const operands = value[op];
	return Array.isArray(operands) ? operands : [operands];
}

/** The node with operands under op: a pair, a list, or the single operand of not and exists. */
export function build(op: ExprOp, operands: readonly unknown[]): unknown {
	if (op === "path" || op === "literal") return operands[0];
	if (op === "not" || op === "exists") return { [op]: operands[0] };
	return { [op]: operands };
}

function firstPath(value: unknown, fallback: string): string {
	if (isPath(value)) return value;
	return operandsOf(value).find(isPath) ?? fallback;
}

/** What value becomes when the builder switches it to op, keeping what still fits. */
export function convert(
	value: unknown,
	op: ExprOp,
	defaultPath: string,
): unknown {
	const current = opOf(value);
	if (op === current) return value;
	const operands = operandsOf(value);
	if (op === "path") return firstPath(value, defaultPath);
	if (op === "literal") return true;
	if (op === "exists") return { exists: firstPath(value, defaultPath) };
	if (op === "not") return { not: value };
	if (isList(op))
		return {
			[op]: isList(current)
				? operands
				: [value, op === "coalesce" ? null : true],
		};
	const pair = isBinary(current)
		? operands
		: [firstPath(value, defaultPath), null];
	return { [op]: pair };
}

/** The text of a literal in its field: a plain string as it is, anything else as JSON. */
export function literalText(value: unknown): string {
	if (isRecord(value) && "$literal" in value)
		return JSON.stringify(value.$literal);
	return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The literal a field gives: JSON when it reads as JSON (numbers, true, false, null, quoted strings),
 * the text as a string otherwise; a string that starts with "$", a list or an object is wrapped in
 * $literal so that it is not read as a path or an operator.
 */
export function readLiteral(text: string): unknown {
	let value: unknown = text;
	try {
		value = JSON.parse(text);
	} catch {
		value = text;
	}
	const wrapped =
		(typeof value === "string" && value.startsWith("$")) ||
		(typeof value === "object" && value !== null);
	return wrapped ? { $literal: value } : value;
}
