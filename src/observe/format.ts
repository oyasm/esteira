/**
 * Small formatting helpers shared by renderTree and toMermaid: durations, which statuses show one, and the
 * path index of a run's tree. Layer: observe.
 */
import type { NodeStatus } from "../domain/context";
import type { MonitorNode } from "./monitor-types";

/** Statuses whose duration is not shown: the node has not finished, or never ran. */
export const NO_DURATION: readonly NodeStatus[] = [
	"pending",
	"running",
	"skipped",
];

/** "250ms" below a second, "1.5s" from there on. */
export function duration(ms: number): string {
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Statuses of an item that is finished without trouble. */
const ITEM_DONE: readonly NodeStatus[] = ["ok", "restored", "skipped"];

/** True for an item of a map that ended without trouble (ok, restored or skipped). */
export function itemDone(item: MonitorNode): boolean {
	return ITEM_DONE.includes(item.status);
}

/** "3/5": the items of a map that are done, out of its list; undefined before the list is known. */
export function itemProgress(node: MonitorNode): string | undefined {
	if (node.items === undefined) return undefined;
	return `${node.children.filter(itemDone).length}/${node.items}`;
}

/** The nodes of a run by path; when fused nodes share a path, the outermost (first) wins. */
export function index(
	root: MonitorNode,
	into = new Map<string, MonitorNode>(),
): Map<string, MonitorNode> {
	if (!into.has(root.path)) into.set(root.path, root);
	for (const child of root.children) index(child, into);
	return into;
}
