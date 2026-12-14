/** Kind definition of a step: a function, or { run } with its policy and a nested pipe as target. Layer: domain. */
import type { Description, StepNode } from "../node";
import type { KindDef } from "./def";

function policyOf(node: StepNode): Description["policy"] {
	const policy: NonNullable<Description["policy"]> = {};
	if (node.options?.retry) policy.retry = node.options.retry.times;
	if (node.options?.timeout !== undefined)
		policy.timeout = node.options.timeout;
	if (node.options?.settle) policy.settle = true;
	return Object.keys(policy).length > 0 ? policy : undefined;
}

export const stepKind: KindDef<StepNode> = {
	children: (node) => (node.target ? [node.target] : []),
	functions: (node) => (node.fn ? [node.fn] : []),
	describe(node) {
		const policy = policyOf(node);
		return policy ? { policy } : {};
	},
	structure(node) {
		const marks: ReturnType<KindDef<StepNode>["structure"]> = {};
		if (node.options?.encode || node.options?.decode) marks.codec = true;
		if (node.options?.snapshot === false) marks.snapshot = false;
		if (node.options?.settle) marks.outcome = true;
		return marks;
	},
	entries: (node) => [node],
	undo: (node) => node.undo ?? node.target?.undo,
};
