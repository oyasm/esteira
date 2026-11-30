/** Kind definition of a parallel group: branches that all receive the state from before the group. Layer: domain. */
import type { Description, ParallelNode } from "../node";
import type { KindDef } from "./def";

function policyOf(node: ParallelNode): Description["policy"] {
	const policy: NonNullable<Description["policy"]> = {};
	if (node.concurrency !== undefined) policy.concurrency = node.concurrency;
	if (node.settle) policy.settle = true;
	return Object.keys(policy).length > 0 ? policy : undefined;
}

export const parallelKind: KindDef<ParallelNode> = {
	children: (node) => node.stages,
	functions: () => [],
	describe(node) {
		const policy = policyOf(node);
		return policy ? { policy } : {};
	},
	structure: (node) => (node.settle ? { settle: true } : {}),
	entries: (node) => node.stages,
	undo: () => undefined,
};
