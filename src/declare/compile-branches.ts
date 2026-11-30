/**
 * Compilation of the two nodes that hold other nodes by value: { when, run } and { strategy, cases }. The
 * compiler of a node value is passed in, so this module does not depend on the one that calls it.
 * Layer: declare.
 */
import type { CompiledNode, StrategyNode, WhenNode } from "../domain/node";
import {
	type At,
	declarationError,
	finish,
	isRecord,
	needFunction,
	noAsyncInSync,
	validateName,
} from "./compile-options";

/** Compiles one node value placed at a path. */
export type Compile = (value: unknown, at: At) => CompiledNode;

/**
 * The target of a when, as a node value: { when, run } targets run, { when, run, ...policy } targets
 * { run, ...policy } (the shape { when, then: { run, ...policy } } had), and the deprecated { when, then }
 * targets then. Both spellings compile to the same tree, so describe, version and snapshots agree.
 */
function whenTarget(value: Record<string, unknown>, at: At): unknown {
	if (Object.hasOwn(value, "then")) {
		if (value.then === undefined)
			throw declarationError("invalid-node", "when needs run", at);
		return value.then;
	}
	const { when: _predicate, ...run } = value;
	if (run.run === undefined)
		throw declarationError("invalid-node", "when needs run", at);
	return Object.keys(run).length === 1 ? run.run : run;
}

export function compileWhen(
	value: Record<string, unknown>,
	at: At,
	compile: Compile,
): WhenNode {
	const predicate = value.when;
	needFunction<boolean>(predicate, at, "when");
	noAsyncInSync(predicate, at, "when predicate");
	const target = compile(whenTarget(value, at), at);
	return finish(
		{
			kind: "when",
			name: at.name,
			path: at.path,
			mode: at.mode,
			predicate,
			target,
		},
		value,
	);
}

export function compileStrategy(
	value: Record<string, unknown>,
	at: At,
	compile: Compile,
): StrategyNode {
	const selector = value.strategy;
	needFunction<string>(selector, at, "strategy");
	noAsyncInSync(selector, at, "strategy selector");
	const declared = value.cases;
	if (!isRecord(declared) || Object.keys(declared).length === 0) {
		throw declarationError(
			"empty-cases",
			"a strategy needs at least one case",
			at,
		);
	}
	const names = Object.keys(declared);
	if (value.otherwise !== undefined && names.includes("otherwise")) {
		throw declarationError(
			"otherwise-conflict",
			'a case named "otherwise" cannot be used with the otherwise option',
			at,
		);
	}
	const cases: Record<string, CompiledNode> = Object.create(null);
	for (const name of names) {
		const path = `${at.path}:${name}`;
		validateName(name, at.pipe, "case", path);
		cases[name] = compile(declared[name], {
			...at,
			name,
			path,
		});
	}
	const otherwise =
		value.otherwise === undefined
			? {}
			: {
					otherwise: compile(value.otherwise, {
						...at,
						name: "otherwise",
						path: `${at.path}:otherwise`,
					}),
				};
	return finish(
		{
			kind: "strategy",
			name: at.name,
			path: at.path,
			mode: at.mode,
			selector,
			cases: Object.freeze(cases),
			...otherwise,
		},
		value,
	);
}
