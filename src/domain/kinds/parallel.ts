/**
 * Kind definition of a parallel group: branches that all receive the state from before the group (plus, for a
 * branch with needs, the outputs of the branches it needs, directly or not). Layer: domain.
 */
import type { Description, ParallelNode } from "../node";
import type { KindDef, StructureMarks } from "./def";

type Needs = Readonly<Record<string, readonly string[]>>;

/** A mutable copy of the needs of a group, for its description. */
function needsCopy(needs: Needs): Record<string, string[]> {
	const copy: Record<string, string[]> = {};
	for (const [name, list] of Object.entries(needs)) copy[name] = [...list];
	return copy;
}

function policyOf(node: ParallelNode): Description["policy"] {
	const policy: NonNullable<Description["policy"]> = {};
	if (node.concurrency !== undefined) policy.concurrency = node.concurrency;
	if (node.settle) policy.settle = true;
	if (node.needs) policy.needs = needsCopy(node.needs);
	return Object.keys(policy).length > 0 ? policy : undefined;
}

/**
 * settle and needs, each only when present, so a group without them keeps the version it always had. needs
 * is hashed because it decides which outputs a branch's state holds.
 */
function structureOf(node: ParallelNode): StructureMarks {
	if (!node.settle && !node.needs) return {};
	const marks: StructureMarks & { needs?: Needs } = {};
	if (node.settle) marks.settle = true;
	if (node.needs) marks.needs = node.needs;
	return marks;
}

export const parallelKind: KindDef<ParallelNode> = {
	children: (node) => node.stages,
	functions: () => [],
	describe(node) {
		const policy = policyOf(node);
		return policy ? { policy } : {};
	},
	structure: structureOf,
	entries: (node) => node.stages,
	undo: () => undefined,
};
