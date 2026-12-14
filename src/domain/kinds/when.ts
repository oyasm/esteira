/** Kind definition of a when: a predicate that runs or skips its target, at the same path. Layer: domain. */
import { outcomeOf, type WhenNode } from "../node";
import type { KindDef } from "./def";
import { kindOf } from "./index";

export const whenKind: KindDef<WhenNode> = {
	children: (node) => [node.target],
	functions: (node) => [node.predicate],
	describe: () => ({}),
	// Its run shares its path: the outcome mark of the run belongs to the when.
	structure: (node) => (outcomeOf(node.target) ? { outcome: true } : {}),
	entries: (node) => [node],
	undo: (node) => kindOf(node.target).undo(node.target),
};
