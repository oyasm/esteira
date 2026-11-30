/** @internal Pure helpers over paths and Description trees, shared by the monitor, renderTree and toMermaid. */
import type { Description } from "./compile";
import type { NodeKind } from "./types";

/** "payment:card/auth" -> "payment:card" -> "payment" -> "" -> undefined; a group "(a+b)" -> "". */
export function parentPath(path: string): string | undefined {
	if (path === "") return undefined;
	const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf(":"));
	return cut < 0 ? "" : path.slice(0, cut);
}

/** Ancestors from the closest to the farthest, without the path itself and without the root "". */
export function ancestorPaths(path: string): string[] {
	const out: string[] = [];
	for (
		let at = parentPath(path);
		at !== undefined && at !== "";
		at = parentPath(at)
	) {
		out.push(at);
	}
	return out;
}

/** True when path is the ancestor itself or lies under it ("/" children, ":" cases); "" contains everything. */
export function isWithin(path: string, ancestor: string): boolean {
	if (ancestor === "") return true;
	return (
		path === ancestor ||
		path.startsWith(`${ancestor}/`) ||
		path.startsWith(`${ancestor}:`)
	);
}

/** Decides whether an inner node with the same path is fused into the outer one. Default: always. */
export type CanFuse = (outer: Description, inner: Description) => boolean;

const always: CanFuse = () => true;

/**
 * The fusion rule: while a node has exactly one child with the same path as itself, that child is fused into
 * it (a `when` and its target, a step and the pipe it runs). Returns the chain, outer first.
 */
function chainOf(d: Description, canFuse: CanFuse): Description[] {
	const chain = [d];
	let at = d;
	for (;;) {
		const only = at.children.length === 1 ? at.children[0] : undefined;
		if (only === undefined || only.path !== at.path || !canFuse(at, only)) {
			return chain;
		}
		chain.push(only);
		at = only;
	}
}

/** The children after fusing same-path chains: those of the innermost node of the chain. */
export function mergedChildren(
	d: Description,
	canFuse: CanFuse = always,
): Description[] {
	const chain = chainOf(d, canFuse);
	return (chain[chain.length - 1] as Description).children;
}

/** The kinds of the fused chain, outer to inner. */
export function kindChain(
	d: Description,
	canFuse: CanFuse = always,
): NodeKind[] {
	return chainOf(d, canFuse).map((node) => node.kind);
}

/** The policies of the fused chain; values of the outer node win. */
export function mergedPolicy(
	d: Description,
	canFuse: CanFuse = always,
): NonNullable<Description["policy"]> | undefined {
	const merged: NonNullable<Description["policy"]> = {};
	for (const node of chainOf(d, canFuse).reverse()) {
		Object.assign(merged, node.policy);
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}
