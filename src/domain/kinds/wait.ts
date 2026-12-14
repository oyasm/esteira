/**
 * Kind definition of a wait: a leaf that suspends the run until a signal arrives (or, for a sleep, until its
 * time has come). Its functions are data, validate and the until of a sleep; it has no children and no policy. Layer: domain.
 */
import type { NodeFn, WaitNode } from "../node";
import type { KindDef } from "./def";

export const waitKind: KindDef<WaitNode> = {
	children: () => [],
	functions(node) {
		const found: NodeFn<unknown>[] = [];
		if (node.data) found.push(node.data);
		if (node.validate) found.push(node.validate);
		if (node.wake && "until" in node.wake) found.push(node.wake.until);
		return found;
	},
	describe: () => ({}),
	// A sleep completes without a signal: the version tells it from a wait.
	structure: (node) => (node.wake ? { sleep: true } : {}),
	entries: (node) => [node],
	undo: () => undefined,
};
