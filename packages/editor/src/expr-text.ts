/**
 * The text form of an expression: printing an Expr in the syntax parseExpr reads, and reading text back
 * with parseExpr, the error kept with its position. Layer: editor
 */
import { type Expr, parseExpr, type SpecIssue } from "@esteira/core/spec";
import { isRecord } from "@esteira/ui-model";

const INFIX: Readonly<Record<string, string>> = {
	eq: "==",
	ne: "!=",
	lt: "<",
	lte: "<=",
	gt: ">",
	gte: ">=",
	in: "in",
};
const POWER = { or: 1, and: 2, compare: 3, not: 4, atom: 5 } as const;
/** ?? binds as || does; next to && or || parseExpr wants parentheses, so these never mix bare. */
const COALESCE = 1;

type Printed =
	| {
			readonly text: string;
			readonly power: number;
			/** Which chain it is, when it is one: a chain of another kind is wrapped. */
			readonly chain?: "and" | "or" | "coalesce";
	  }
	| undefined;

const wrap = (printed: Printed, min: number): string | undefined =>
	printed === undefined
		? undefined
		: printed.power < min
			? `(${printed.text})`
			: printed.text;

function atom(value: unknown): Printed {
	if (value === null || typeof value === "boolean")
		return { text: String(value), power: POWER.atom };
	if (typeof value === "number")
		return Number.isFinite(value)
			? { text: String(value), power: POWER.atom }
			: undefined;
	if (typeof value !== "string") return undefined;
	const text = value.startsWith("$") ? value : JSON.stringify(value);
	return { text, power: POWER.atom };
}

function list(
	items: unknown,
	joiner: string,
	power: number,
	chain: "and" | "or" | "coalesce",
): Printed {
	if (!Array.isArray(items) || items.length < 2) return undefined;
	const parts = items.map((item) => {
		const printed = print(item);
		const mixes =
			printed?.chain !== undefined &&
			printed.chain !== chain &&
			(chain === "coalesce" || printed.chain === "coalesce");
		return mixes ? `(${printed.text})` : wrap(printed, power + 1);
	});
	if (parts.some((part) => part === undefined)) return undefined;
	return { text: parts.join(` ${joiner} `), power, chain };
}

function operator(record: Record<string, unknown>): Printed {
	const [key, operands] = Object.entries(record)[0] ?? [];
	if (key === undefined || Object.keys(record).length !== 1) return undefined;
	if (key === "$literal")
		return typeof operands === "string"
			? { text: JSON.stringify(operands), power: POWER.atom }
			: undefined;
	if (key === "and") return list(operands, "&&", POWER.and, "and");
	if (key === "or") return list(operands, "||", POWER.or, "or");
	if (key === "coalesce") return list(operands, "??", COALESCE, "coalesce");
	if (key === "not") {
		const inner = wrap(print(operands), POWER.not);
		return inner === undefined
			? undefined
			: { text: `!${inner}`, power: POWER.not };
	}
	const symbol = INFIX[key];
	if (symbol === undefined || !Array.isArray(operands) || operands.length !== 2)
		return undefined;
	const [left, right] = operands.map((side) =>
		wrap(print(side), POWER.compare + 1),
	);
	if (left === undefined || right === undefined) return undefined;
	return { text: `${left} ${symbol} ${right}`, power: POWER.compare };
}

function print(value: unknown): Printed {
	return isRecord(value) ? operator(value) : atom(value);
}

/**
 * The text parseExpr reads back as the same expression; undefined when the text syntax cannot say it
 * (exists, a $literal list or object, an and, or or coalesce of fewer than two items): the builder edits
 * those.
 */
export function exprToText(value: unknown): string | undefined {
	return print(value)?.text;
}

/** What reading a text gives: the expression, or the message and the position where it failed. */
export type ReadExpr =
	| { readonly ok: true; readonly expr: Expr }
	| { readonly ok: false; readonly message: string; readonly position: number };

const POSITION = /at position (\d+)/;

function issuesOf(error: unknown): readonly SpecIssue[] {
	if (!isRecord(error) || !isRecord(error.details)) return [];
	const issues = error.details.issues;
	return Array.isArray(issues) ? issues : [];
}

/** Reads the text of an expression with parseExpr; a syntax error keeps its position in the text. */
export function readExprText(text: string): ReadExpr {
	try {
		return { ok: true, expr: parseExpr(text) };
	} catch (error) {
		const message =
			issuesOf(error)[0]?.message ??
			(error instanceof Error ? error.message : String(error));
		const position = Number(POSITION.exec(message)?.[1] ?? 0);
		return { ok: false, message, position };
	}
}
