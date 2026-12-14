/**
 * parseExpr: a small Pratt parser that turns the text people write ("$total > 100 && $user.vip") into the
 * canonical Expr AST. Paths are checked with the same rules as the rest of a spec.
 * Layer: spec
 */
import { EsteiraError } from "../domain/errors";
import { type Expr, type ExprPath, MAX_EXPR_DEPTH } from "../domain/expr";
import { inspectSpecExpr } from "./expr-inspect";
import { parsePath } from "./paths";

/** A token; the ones that carry a value or a path say so in their type. */
type Token =
	| {
			readonly kind: "number";
			readonly text: string;
			readonly value: number;
			readonly at: number;
	  }
	| {
			readonly kind: "string";
			readonly text: string;
			readonly value: string;
			readonly at: number;
	  }
	| {
			readonly kind: "path";
			readonly text: ExprPath;
			readonly at: number;
	  }
	| {
			readonly kind: "word" | "op" | "end";
			readonly text: string;
			readonly at: number;
	  };

/** Longest operators first, so "<=" is not read as "<". */
const OPERATORS = [
	"??",
	"&&",
	"||",
	"==",
	"!=",
	"<=",
	">=",
	"<",
	">",
	"!",
	"(",
	")",
	"-",
];
const PATH = /\$[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_]+)*/y;
const NUMBER = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t" };

function fail(text: string, at: number, message: string): never {
	throw new EsteiraError(
		"invalid-spec",
		{
			pipe: "",
			issues: [
				{
					code: "invalid_expr",
					pointer: "",
					message: `${message} at position ${at} of "${text}"`,
				},
			],
		},
		`esteira: invalid expression at position ${at}: ${message}`,
	);
}

function match(pattern: RegExp, text: string, at: number): string | undefined {
	pattern.lastIndex = at;
	return pattern.exec(text)?.[0];
}

function readString(text: string, at: number): Token {
	const quote = text[at] ?? "";
	let value = "";
	for (let i = at + 1; i < text.length; i++) {
		const char = text[i] ?? "";
		if (char === quote) return { kind: "string", text: quote, value, at };
		if (char === "\\") {
			i++;
			if (i >= text.length) break;
			value += ESCAPES[text[i] ?? ""] ?? text[i];
		} else value += char;
	}
	return fail(text, at, "unterminated string");
}

const isExprPath = (text: string): text is ExprPath => text.startsWith("$");

function readToken(text: string, at: number): Token {
	const char = text[at] ?? "";
	if (char === "'" || char === '"') return readString(text, at);
	if (char === "$") {
		const path = match(PATH, text, at);
		if (path === undefined || !isExprPath(path) || !parsePath(path))
			return fail(text, at, "invalid path");
		return { kind: "path", text: path, at };
	}
	const number = match(NUMBER, text, at);
	if (number !== undefined)
		return { kind: "number", text: number, value: Number(number), at };
	const word = match(WORD, text, at);
	if (word !== undefined) return { kind: "word", text: word, at };
	const op = OPERATORS.find((candidate) => text.startsWith(candidate, at));
	if (op !== undefined) return { kind: "op", text: op, at };
	return fail(text, at, `unexpected "${char}"`);
}

function tokenize(text: string): Token[] {
	const tokens: Token[] = [];
	let at = 0;
	for (;;) {
		while (/\s/.test(text[at] ?? "")) at++;
		if (at >= text.length) break;
		const token = readToken(text, at);
		tokens.push(token);
		at =
			token.kind === "string" ? skipString(text, at) : at + token.text.length;
	}
	tokens.push({ kind: "end", text: "end of text", at: text.length });
	return tokens;
}

/** Position after the string that starts at `at` (escapes make its length differ from its value). */
function skipString(text: string, at: number): number {
	const quote = text[at];
	let i = at + 1;
	while (i < text.length && text[i] !== quote) i += text[i] === "\\" ? 2 : 1;
	return i + 1;
}

/** Binding power of the infix operators; "in" is a word. "??" binds as "||" does, and the two never mix. */
const INFIX: Readonly<Record<string, number>> = {
	"??": 1,
	"||": 1,
	"&&": 2,
	"==": 3,
	"!=": 3,
	"<": 3,
	"<=": 3,
	">": 3,
	">=": 3,
	in: 3,
};
type Binary = (left: Expr, right: Expr) => Expr;
/** The node each comparison builds. */
const COMPARE: Readonly<Record<string, Binary>> = {
	"==": (left, right) => ({ eq: [left, right] }),
	"!=": (left, right) => ({ ne: [left, right] }),
	"<": (left, right) => ({ lt: [left, right] }),
	"<=": (left, right) => ({ lte: [left, right] }),
	">": (left, right) => ({ gt: [left, right] }),
	">=": (left, right) => ({ gte: [left, right] }),
	in: (left, right) => ({ in: [left, right] }),
};
const PREFIX_POWER = 4;

class Parser {
	private index = 0;
	private depth = 0;
	/** The nodes written in parentheses: only those may mix ?? with && or ||. */
	private readonly grouped = new WeakSet<object>();

	constructor(
		private readonly text: string,
		private readonly tokens: readonly Token[],
	) {}

	private peek(): Token {
		return this.tokens[this.index] as Token;
	}

	private next(): Token {
		const token = this.peek();
		if (token.kind !== "end") this.index++;
		return token;
	}

	private fail(token: Token, expected: string): never {
		return fail(
			this.text,
			token.at,
			`expected ${expected}, found ${token.text}`,
		);
	}

	parse(): Expr {
		const expr = this.expression(0);
		const rest = this.peek();
		if (rest.kind !== "end") this.fail(rest, "an operator or the end");
		return expr;
	}

	private expression(minPower: number): Expr {
		if (++this.depth > MAX_EXPR_DEPTH)
			fail(this.text, this.peek().at, "expression nested too deeply");
		let left = this.prefix();
		for (;;) {
			const token = this.peek();
			const power =
				token.kind === "op" || token.text === "in"
					? INFIX[token.text]
					: undefined;
			if (power === undefined || power <= minPower) break;
			this.next();
			const right = this.expression(power);
			this.checkMix(token, left, right);
			left = combine(token.text, left, right);
		}
		this.depth--;
		return left;
	}

	/** As in JavaScript, ?? next to && or || needs parentheses: an operand of the other kind must be grouped. */
	private checkMix(token: Token, left: Expr, right: Expr): void {
		const op = token.text;
		if (op !== "??" && op !== "&&" && op !== "||") return;
		const clashes = (operand: Expr): boolean => {
			if (typeof operand !== "object" || operand === null) return false;
			if (this.grouped.has(operand)) return false;
			return op === "??"
				? "and" in operand || "or" in operand
				: "coalesce" in operand;
		};
		if (clashes(left) || clashes(right))
			fail(
				this.text,
				token.at,
				"?? cannot be mixed with && or || without parentheses",
			);
	}

	private prefix(): Expr {
		const token = this.next();
		switch (token.kind) {
			case "path":
				return token.text;
			case "number":
				return token.value;
			case "string":
				return literalString(token.value);
			case "word":
				return this.word(token);
			default:
				return this.operator(token);
		}
	}

	private word(token: Token): Expr {
		switch (token.text) {
			case "true":
				return true;
			case "false":
				return false;
			case "null":
				return null;
			default:
				return fail(this.text, token.at, `unknown word "${token.text}"`);
		}
	}

	private operator(token: Token): Expr {
		if (token.text === "!") return { not: this.expression(PREFIX_POWER) };
		if (token.text === "-") {
			const number = this.next();
			if (number.kind !== "number") this.fail(number, "a number after -");
			return -number.value;
		}
		if (token.text === "(") {
			const inner = this.expression(0);
			const close = this.next();
			if (close.text !== ")" || close.kind !== "op") this.fail(close, ")");
			if (typeof inner === "object" && inner !== null) this.grouped.add(inner);
			return inner;
		}
		return this.fail(token, "a value");
	}
}

/** A string literal; one that starts with "$" would read as a path, so it is wrapped. */
function literalString(value: string): Expr {
	return value.startsWith("$") ? { $literal: value } : value;
}

const andItems = (expr: Expr): readonly Expr[] =>
	typeof expr === "object" && expr !== null && "and" in expr
		? expr.and
		: [expr];
const orItems = (expr: Expr): readonly Expr[] =>
	typeof expr === "object" && expr !== null && "or" in expr ? expr.or : [expr];
const coalesceItems = (expr: Expr): readonly Expr[] =>
	typeof expr === "object" && expr !== null && "coalesce" in expr
		? expr.coalesce
		: [expr];

/** An infix node; a chain of &&, || or ?? becomes one flat list. */
function combine(op: string, left: Expr, right: Expr): Expr {
	if (op === "??") return { coalesce: [...coalesceItems(left), right] };
	if (op === "&&") return { and: [...andItems(left), right] };
	if (op === "||") return { or: [...orItems(left), right] };
	const build = COMPARE[op];
	if (build === undefined)
		throw new TypeError(`esteira: no infix operator "${op}"`);
	return build(left, right);
}

/**
 * Parses the text of an expression into the JSON AST (`Expr`) that a spec holds. Operators, by
 * precedence: `||` and `??`, `&&`, comparisons (`== != < <= > >=` and `in`), `!`; parentheses group;
 * operands are paths (`$a.b`), numbers, strings in single or double quotes, `true`, `false` and `null`.
 * A chain `a ?? b ?? c` is one `coalesce`; as in JavaScript, `??` next to `&&` or `||` needs parentheses.
 * @throws EsteiraError "invalid-spec" with an issue `invalid_expr` that names the position, when the text
 * is not an expression, mixes `??` with `&&` or `||` without parentheses, or exceeds the limits (32
 * levels, 1000 nodes).
 * @example
 * parseExpr("$total > 100 && $user.vip");
 * // { and: [{ gt: ["$total", 100] }, "$user.vip"] }
 * parseExpr("$input.label ?? $version.label ?? 'untitled'");
 * // { coalesce: ["$input.label", "$version.label", "untitled"] }
 */
export function parseExpr(text: string): Expr {
	const expr = new Parser(text, tokenize(text)).parse();
	const [problem] = inspectSpecExpr(expr).problems;
	if (problem) fail(text, 0, problem.message);
	return expr;
}
