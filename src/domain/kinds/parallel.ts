/** Kind definition of a parallel group: branches that all receive the state from before the group. Layer: domain. */
import type { ParallelNode } from "../node";
import type { KindDef } from "./def";

export const parallelKind: KindDef<ParallelNode> = {
	children: (node) => node.stages,
	functions: () => [],
	describe: (node) =>
		node.concurrency !== undefined
			? { policy: { concurrency: node.concurrency } }
			: {},
	structure: () => ({}),
	render: { label: "parallel" },
	mermaid: { shape: "branches" },
};
