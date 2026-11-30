/**
 * The choice of a strategy: the case it runs for a key, and node:end "skipped" for the cases it does not
 * run. Layer: exec.
 */

import { EsteiraError } from "../domain/errors";
import type { CompiledNode, StrategyNode } from "../domain/node";
import { emitChoice, emitSkipped } from "./emit";
import { fail } from "./failure";
import type { Scope } from "./scope";
import type { Frame } from "./state";

/** The case a strategy runs for key: an own case, else otherwise, else undefined. */
function chooseCase(node: StrategyNode, key: string): CompiledNode | undefined {
	const cases = node.cases;
	return Object.hasOwn(cases, key) ? cases[key] : node.otherwise;
}

/** node:end "skipped" for every case but the chosen one, in declaration order, otherwise last. */
function skipUnchosen(
	f: Frame,
	scope: Scope,
	node: StrategyNode,
	chosen: CompiledNode,
): void {
	if (!f.active) return;
	for (const other of Object.values(node.cases))
		if (other !== chosen) emitSkipped(f, scope, other);
	if (node.otherwise && node.otherwise !== chosen)
		emitSkipped(f, scope, node.otherwise);
}

/**
 * The case a strategy runs for key, after node:choice and node:end "skipped" for the others. Without a
 * case and without otherwise, throws EsteiraError "unmatched-case" (phase "choice").
 */
export function choose(
	f: Frame,
	scope: Scope,
	node: StrategyNode,
	key: string,
	attempt: number,
): CompiledNode {
	const chosen = chooseCase(node, key);
	if (!chosen)
		throw fail(
			f,
			new EsteiraError("unmatched-case", { path: node.path, key }),
			node,
			attempt,
			"choice",
			scope,
		);
	emitChoice(f, scope, node, key);
	skipUnchosen(f, scope, node, chosen);
	return chosen;
}
