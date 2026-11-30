/**
 * Inspection of an expression of a spec: the structural checks of the domain plus the two rules a spec adds
 * (the domain evaluator stays total, so it accepts what these refuse). Layer: spec
 */
import { type ExprReport, inspectExpr } from "../domain/expr-inspect";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isPath = (value: unknown): boolean =>
	typeof value === "string" && value.startsWith("$");

/** The right side of an in: a path, or a { $literal } holding an array or an object; nothing else can contain. */
function isCollection(operand: unknown): boolean {
	if (isPath(operand)) return true;
	if (!isRecord(operand) || !Object.hasOwn(operand, "$literal")) return false;
	const literal = operand.$literal;
	return Array.isArray(literal) || isRecord(literal);
}

function walk(expr: unknown, pointer: string, report: ExprReport): void {
	if (!isRecord(expr)) return;
	const [key] = Object.keys(expr);
	if (key === undefined || key === "$literal" || key === "exists") return;
	const arg = expr[key];
	if (key === "not") {
		walk(arg, `${pointer}/not`, report);
		return;
	}
	if (!Array.isArray(arg)) return;
	if ((key === "and" || key === "or") && arg.length === 0)
		report.problems.push({
			pointer: `${pointer}/${key}`,
			message: `${key} takes at least one expression (an empty list is refused)`,
		});
	if (key === "in" && !isCollection(arg[1]))
		report.problems.push({
			pointer: `${pointer}/in/1`,
			message:
				"the right side of in must be a path or a { $literal } array or object",
		});
	arg.forEach((item, index) => {
		walk(item, `${pointer}/${key}/${index}`, report);
	});
}

/**
 * What inspectExpr reports, plus: an and or or with no expression, and an in whose right side is a literal
 * that is not an array or an object, are invalid_expr. The extra walk only runs on a well-formed expression,
 * so it is bounded by the limits inspectExpr checks.
 */
export function inspectSpecExpr(expr: unknown): ExprReport {
	const report = inspectExpr(expr);
	if (report.problems.length === 0) walk(expr, "", report);
	return report;
}
