/** Kind definition of a when: a predicate that runs or skips its target, at the same path. Layer: domain. */
import type { WhenNode } from "../node";
import type { KindDef } from "./def";

export const whenKind: KindDef<WhenNode> = {
	children: (node) => [node.target],
	functions: (node) => [node.predicate],
	describe: () => ({}),
	structure: () => ({}),
	render: { tag: "when" },
	mermaid: { shape: "gate" },
};
