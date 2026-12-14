/**
 * Structural inspection of an expression without evaluating it: what is malformed (also beyond the depth
 * and node limits) and every path it reads. Safe on any value.
 * Layer: domain
 */

import { isPath, isRecord, MAX_EXPR_DEPTH, MAX_EXPR_NODES } from "./expr";

/** One structural problem of an expression: where (a JSON pointer inside it) and what. */
export interface ExprProblem {
	readonly pointer: string;
	readonly message: string;
}

/** What inspectExpr found: the structural problems and every path the expression reads, with its pointer. */
export interface ExprReport {
	readonly problems: ExprProblem[];
	readonly paths: { readonly pointer: string; readonly path: string }[];
}

const BINARY = new Set(["eq", "ne", "lt", "lte", "gt", "gte", "in"]);
const LIST = new Set(["and", "or", "coalesce"]);

class Inspector {
	readonly report: ExprReport = { problems: [], paths: [] };
	private nodes = 0;
	private tooBig = false;

	problem(pointer: string, message: string): void {
		this.report.problems.push({ pointer, message });
	}

	visit(expr: unknown, pointer: string, depth: number): void {
		this.nodes++;
		if (this.nodes > MAX_EXPR_NODES) {
			if (!this.tooBig)
				this.problem(
					pointer,
					`an expression has at most ${MAX_EXPR_NODES} nodes`,
				);
			this.tooBig = true;
			return;
		}
		if (depth > MAX_EXPR_DEPTH) {
			this.problem(
				pointer,
				`an expression nests at most ${MAX_EXPR_DEPTH} levels`,
			);
			return;
		}
		if (isPath(expr)) this.report.paths.push({ pointer, path: expr });
		else if (isRecord(expr)) this.operator(expr, pointer, depth);
		else if (typeof expr === "number" && !Number.isFinite(expr))
			this.problem(pointer, "a number in an expression must be finite");
		else if (
			typeof expr !== "string" &&
			typeof expr !== "number" &&
			typeof expr !== "boolean" &&
			expr !== null
		)
			this.problem(
				pointer,
				"not an expression (a path, a literal or an operator)",
			);
	}

	private operator(
		expr: Record<string, unknown>,
		pointer: string,
		depth: number,
	): void {
		const keys = Object.keys(expr);
		const [key] = keys;
		if (keys.length !== 1 || key === undefined) {
			this.problem(pointer, "an operator object has exactly one key");
			return;
		}
		const arg = expr[key];
		const where = `${pointer}/${key}`;
		if (BINARY.has(key))
			this.list(arg, where, depth, 2, `${key} takes a pair [left, right]`);
		else if (LIST.has(key))
			this.list(
				arg,
				where,
				depth,
				undefined,
				`${key} takes a list of expressions`,
			);
		else if (key === "not") this.visit(arg, where, depth + 1);
		else if (key === "exists") this.exists(arg, where);
		else if (key !== "$literal")
			this.problem(
				where,
				`unknown operator "${key}" (use $literal, eq, ne, lt, lte, gt, gte, in, and, or, not, exists or coalesce)`,
			);
	}

	private list(
		arg: unknown,
		where: string,
		depth: number,
		length: number | undefined,
		message: string,
	): void {
		if (
			!Array.isArray(arg) ||
			(length !== undefined && arg.length !== length)
		) {
			this.problem(where, message);
			return;
		}
		for (const [index, item] of arg.entries())
			this.visit(item, `${where}/${index}`, depth + 1);
	}

	private exists(arg: unknown, where: string): void {
		if (isPath(arg)) this.report.paths.push({ pointer: where, path: arg });
		else this.problem(where, "exists takes a path like $step.key");
	}
}

/**
 * Walks an expression without evaluating it: reports what is malformed (also deeper than
 * MAX_EXPR_DEPTH levels or with more than MAX_EXPR_NODES nodes) and the paths it reads. Safe on any value.
 */
export function inspectExpr(expr: unknown): ExprReport {
	const inspector = new Inspector();
	inspector.visit(expr, "", 0);
	return inspector.report;
}
