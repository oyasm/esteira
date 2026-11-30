/** Kind definition of a when: a predicate that runs or skips its target, at the same path. Layer: domain. */
import type { WhenNode } from "../node";
import type { KindDef } from "./def";
import { kindOf } from "./index";

export const whenKind: KindDef<WhenNode> = {
	children: (node) => [node.target],
	functions: (node) => [node.predicate],
	describe: () => ({}),
	structure: () => ({}),
	entries: (node) => [node],
	undo: (node) => kindOf(node.target).undo(node.target),
};
