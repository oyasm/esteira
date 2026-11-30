/**
 * The functions a spec builds from a path or an expression: the selector of a strategy, the predicate of a
 * when and the list of a map, each tagged with its source so toJSON writes it back. Layer: spec.
 */
import type { Expr } from "../domain/expr";
import type { SpecPath } from "../types";
import { compileSource } from "./expr-compile";
import type { State } from "./paths";
import { NO_CTX, tagged } from "./tags";

/** The selector of a strategy: the value at text, as a string; an object, function, symbol or bigint throws. */
export function selectorOf(source: SpecPath | Expr, path: string) {
	const resolve = compileSource(source);
	const text = typeof source === "string" ? source : "expression";
	return tagged(
		(state: State, ctx = NO_CTX) => {
			const value = resolve(state, ctx);
			const type = typeof value;
			if (
				value !== null &&
				(type === "object" ||
					type === "function" ||
					type === "symbol" ||
					type === "bigint")
			) {
				throw new TypeError(
					`esteira: the selector "${text}" of "${path}" resolved to ${type === "object" ? "an object" : `a ${type}`}; it must resolve to a string, number, boolean, null or undefined`,
				);
			}
			return String(value);
		},
		{ kind: "selector", source },
	);
}

/** The predicate of a when: the value at source, as a boolean. */
export function predicateOf(source: SpecPath | Expr) {
	const resolve = compileSource(source);
	return tagged((state: State, ctx = NO_CTX) => Boolean(resolve(state, ctx)), {
		kind: "predicate",
		source,
	});
}

/** The list of a map: the value at source (the executor checks that it is an array). */
export function listOf(source: SpecPath | Expr) {
	const resolve = compileSource(source);
	return tagged((state: State, ctx = NO_CTX) => resolve(state, ctx), {
		kind: "items",
		source,
	});
}
