/** Kind definition of a strategy: a selector that picks one case by key, or otherwise. Layer: domain. */
import type { CompiledNode, StrategyNode } from "../node";
import type { KindDef } from "./def";

/** The cases in declaration order, otherwise last. */
function casesOf(node: StrategyNode): CompiledNode[] {
	const cases = Object.values(node.cases);
	if (node.otherwise) cases.push(node.otherwise);
	return cases;
}

export const strategyKind: KindDef<StrategyNode> = {
	children: casesOf,
	functions: (node) => [node.selector],
	describe: (node) => ({ cases: casesOf(node).map((c) => c.name) }),
	structure: () => ({}),
	render: { tag: "strategy" },
	mermaid: { shape: "choice" },
};
