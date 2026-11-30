/**
 * parseExpr: a small Pratt parser that turns the text people write ("$total > 100 && $user.vip") into the
 * canonical Expr AST. Paths are checked with the same rules as the rest of a spec.
 * Layer: spec
 */
import { EsteiraError } from "../domain/errors";
import { type Expr, type ExprPath, MAX_EXPR_DEPTH } from "../domain/expr";
import { inspectExpr } from "../domain/expr-inspect";
import { parsePath } from "./paths";

interface Token {
	readonly kind: "number" | "string" | "path" | "word" | "op" | "end";
	readonly text: string;
	readonly value?: number | string;
	readonly at: number;
}

/** Longest operators first, so "<=" is not read as "<". */
const OPERATORS = [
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
	throw new EsteiraError("invalid-spec", {
		pipe: "?",
		issues: [
			{
				code: "invalid_expr",
				pointer: "",
				message: `${message} at position ${at} of "${text}"`,
			},
		],
	});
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

function readToken(text: string, at: number): Token {
	const char = text[at] ?? "";
	if (char === "'" || char === '"') return readString(text, at);
	if (char === "$") {
		const path = match(PATH, text, at);
		if (path === undefined || parsePath(path) === undefined)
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

/** Binding power of the infix operators; "in" is a word. */
const INFIX: Readonly<Record<string, number>> = {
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
const COMPARE: Readonly<Record<string, string>> = {
	"==": "eq",
	"!=": "ne",
	"<": "lt",
	"<=": "lte",
	">": "gt",
	">=": "gte",
	in: "in",
};
const PREFIX_POWER = 4;
const LITERAL_WORDS: Readonly<Record<string, Expr>> = {
	true: true,
	false: false,
	null: null,
};

class Parser {
	private index = 0;
	private depth = 0;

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
			left = combine(token.text, left, this.expression(power));
		}
		this.depth--;
		return left;
	}

	private prefix(): Expr {
		const token = this.next();
		switch (token.kind) {
			case "path":
				return token.text as ExprPath;
			case "number":
				return token.value as number;
			case "string":
				return literalString(token.value as string);
			case "word":
				return this.word(token);
			default:
				return this.operator(token);
		}
	}

	private word(token: Token): Expr {
		if (Object.hasOwn(LITERAL_WORDS, token.text))
			return LITERAL_WORDS[token.text] as Expr;
		return fail(this.text, token.at, `unknown word "${token.text}"`);
	}

	private operator(token: Token): Expr {
		if (token.text === "!") return { not: this.expression(PREFIX_POWER) };
		if (token.text === "-") {
			const number = this.next();
			if (number.kind !== "number") this.fail(number, "a number after -");
			return -(number.value as number);
		}
		if (token.text === "(") {
			const inner = this.expression(0);
			const close = this.next();
			if (close.text !== ")" || close.kind !== "op") this.fail(close, ")");
			return inner;
		}
		return this.fail(token, "a value");
	}
}

/** A string literal; one that starts with "$" would read as a path, so it is wrapped. */
function literalString(value: string): Expr {
	return value.startsWith("$") ? { $literal: value } : value;
}

/** An infix node; a chain of && or || becomes one flat list. */
function combine(op: string, left: Expr, right: Expr): Expr {
	if (op === "&&" || op === "||") {
		const key = op === "&&" ? "and" : "or";
		const items =
			typeof left === "object" && left !== null && key in left
				? (
						left as {
							readonly and?: readonly Expr[];
							readonly or?: readonly Expr[];
						}
					)[key]
				: undefined;
		return { [key]: [...(items ?? [left]), right] } as Expr;
	}
	return { [COMPARE[op] as string]: [left, right] } as Expr;
}

/**
 * Parses the text of an expression into the JSON AST (`Expr`) that a spec holds. Operators, by
 * precedence: `||`, `&&`, comparisons (`== != < <= > >=` and `in`), `!`; parentheses group; operands are
 * paths (`$a.b`), numbers, strings in single or double quotes, `true`, `false` and `null`.
 * @throws EsteiraError "invalid-spec" with an issue `invalid_expr` that names the position, when the text
 * is not an expression or exceeds the limits (32 levels, 1000 nodes).
 * @example
 * parseExpr("$total > 100 && $user.vip");
 * // { and: [{ gt: ["$total", 100] }, "$user.vip"] }
 */
export function parseExpr(text: string): Expr {
	const expr = new Parser(text, tokenize(text)).parse();
	const [problem] = inspectExpr(expr).problems;
	if (problem) fail(text, 0, problem.message);
	return expr;
}
