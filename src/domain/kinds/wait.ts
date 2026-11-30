/**
 * Kind definition of a wait: a leaf that suspends the run until a signal arrives. Its functions are data and
 * validate; it has no children and no policy. Layer: domain.
 */
import type { NodeFn, WaitNode } from "../node";
import type { KindDef } from "./def";

export const waitKind: KindDef<WaitNode> = {
	children: () => [],
	functions(node) {
		const found: NodeFn<unknown>[] = [];
		if (node.data) found.push(node.data);
		if (node.validate) found.push(node.validate);
		return found;
	},
	describe: () => ({}),
	structure: () => ({}),
	entries: (node) => [node],
	undo: () => undefined,
};
