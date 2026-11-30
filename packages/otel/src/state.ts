/** Per-run bookkeeping of the otel observer and the span-tree rules (which span a node hangs from). Layer: otel */

import type { Description } from "@esteira/core/observe";
import type { Span } from "@opentelemetry/api";

export interface RunState {
	pipe: string;
	root: Span;
	/** Spans of the nodes that started and have not ended, by path. */
	open: Map<string, Span>;
	/** Choices that arrived before the node:start of their node, by path. */
	choices: Map<string, string>;
	/** Kind of each node by path, from the description of the pipe (restored nodes carry no kind). */
	kinds: Map<string, string>;
}

/**
 * The template of a path inside map items ("items/~3/x" -> "items/~/x"), as the description has it.
 * Mirrors normalizePath of esteira (src/domain/path.ts), which is not public API.
 */
export const template = (path: string): string =>
	path.replace(/(^|\/)~\d+(?=$|[/:])/g, "$1~");

export function collectKinds(
	node: Description,
	into: Map<string, string>,
): void {
	if (!into.has(node.path)) into.set(node.path, node.kind);
	for (const child of node.children) collectKinds(child, into);
}

/** The last segment of a path and the path of its parent ("" for a root level node). */
function split(path: string): { parent: string; sep: string; key: string } {
	const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf(":"));
	if (cut < 0) return { parent: "", sep: "", key: path };
	return {
		parent: path.slice(0, cut),
		sep: path.charAt(cut),
		key: path.slice(cut + 1),
	};
}

/** The open parallel group of the level of `path` that lists its key, if any. */
function groupOf(
	state: RunState,
	parent: string,
	key: string,
): Span | undefined {
	const prefix = parent === "" ? "" : `${parent}/`;
	for (const [open, span] of state.open) {
		if (!open.startsWith(prefix)) continue;
		const rest = open.slice(prefix.length);
		if (
			rest.startsWith("(") &&
			rest.endsWith(")") &&
			!rest.includes("/") &&
			rest.slice(1, -1).split("+").includes(key)
		) {
			return span;
		}
	}
	return undefined;
}

/**
 * The span a node hangs from: the open parallel group of its level that lists it, else the span of
 * the node that contains it (the nested pipe, the strategy), else the nearest open ancestor, else the run.
 */
export function parentOf(state: RunState, path: string): Span {
	const { parent, sep, key } = split(path);
	const group = sep === ":" ? undefined : groupOf(state, parent, key);
	if (group) return group;
	for (let at = parent; at !== ""; at = split(at).parent) {
		const found = state.open.get(at);
		if (found) return found;
	}
	return state.root;
}
