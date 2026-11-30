/**
 * Kind definition of a map: a selector that gives a list, and a target run once per item. Its only child is
 * the target at the template path "path/~", which stands for every item. Layer: domain.
 */
import type { Description, MapNode } from "../node";
import type { KindDef } from "./def";

function policyOf(node: MapNode): Description["policy"] {
	const policy: NonNullable<Description["policy"]> = {};
	if (node.options?.retry) policy.retry = node.options.retry.times;
	if (node.options?.timeout !== undefined)
		policy.timeout = node.options.timeout;
	if (node.concurrency !== undefined) policy.concurrency = node.concurrency;
	if (node.settle) policy.settle = true;
	return Object.keys(policy).length > 0 ? policy : undefined;
}

export const mapKind: KindDef<MapNode> = {
	children: (node) => [node.target],
	functions: (node) => [node.select],
	describe(node) {
		const policy = policyOf(node);
		return policy ? { policy } : {};
	},
	structure: (node) => (node.settle ? { settle: true } : {}),
	entries: (node) => [node],
	undo: () => undefined,
};
