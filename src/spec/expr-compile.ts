/**
 * Compiles a path or an expression of a spec into one resolver over the state; the paths of an expression
 * are parsed once, and evaluation is the total evaluator of the domain.
 * Layer: spec
 */
import { type Expr, evaluate } from "../domain/expr";
import { inspectExpr } from "../domain/expr-inspect";
import { pathResolver, type Resolver } from "./paths";

/** A resolver for a path ("$a.b") or an already validated expression. */
export function compileSource(source: string | Expr): Resolver {
	if (typeof source === "string") return pathResolver(source);
	const resolvers = new Map<string, Resolver>(
		inspectExpr(source).paths.map(({ path }) => [path, pathResolver(path)]),
	);
	return (state, ctx) =>
		evaluate(source, (path) => resolvers.get(path)?.(state, ctx));
}
