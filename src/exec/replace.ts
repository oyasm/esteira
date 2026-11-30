/**
 * RunOptions.replace: compiles the replacements given by path and resolves the node a run executes at a
 * path. Layer: exec.
 */
import { compileNode } from "../declare/compile";
import { hasWait } from "../domain/facts";
import type { CompiledNode, CompiledPipe } from "../domain/node";
import { lastSegment, normalizePath } from "../domain/path";
import type { AnyRunOptions } from "./hooks";
import type { Frame } from "./state";

/**
 * A replacement of RunOptions.replace: the value compiled at the path it was given for, and compiled again
 * at the path of each map item it stands for (a template path "items/~/x" replaces x in every item).
 */
export interface Replacing {
	readonly node: CompiledNode;
	at(original: CompiledNode): CompiledNode;
}

function replacing(
	pipe: CompiledPipe,
	value: unknown,
	original: CompiledNode,
): Replacing {
	const compile = (at: CompiledNode) =>
		compileNode(value, {
			name: at.name,
			path: at.path,
			mode: at.mode,
			pipe: pipe.name,
		});
	const node = compile(original);
	const items = new Map<string, CompiledNode>();
	return {
		node,
		at(item) {
			let found = items.get(item.path);
			if (!found) {
				found = compile(item);
				items.set(item.path, found);
			}
			return found;
		},
	};
}

/** Compiles RunOptions.replace; throws TypeError for an unknown path or a wait the pipe cannot host. */
export function compileReplace(
	pipe: CompiledPipe,
	replace: AnyRunOptions["replace"],
): ReadonlyMap<string, Replacing> | undefined {
	if (replace === undefined || replace === null) return undefined;
	const out = new Map<string, Replacing>();
	for (const [path, value] of Object.entries(replace as object)) {
		if (value === undefined) continue;
		const template = pipe.byPath.get(normalizePath(path));
		if (template === undefined || path === "") {
			throw new TypeError(`esteira: unknown path in replace: "${path}"`);
		}
		const original =
			template.path === path
				? template
				: { ...template, name: lastSegment(path), path };
		const found = replacing(pipe, value, original);
		// A wait needs the hooks a pipe gets only when it declares one (the trail, the outputs, the snapshot).
		if (hasWait(found.node) && !pipe.facts.waits)
			throw new TypeError(
				`esteira: replace cannot put a wait at "${path}" in a pipe that has none`,
			);
		out.set(path, found);
	}
	return out.size > 0 ? out : undefined;
}

/**
 * The node to run at the path of original: its replacement, if any. A replacement given for the path itself
 * wins over one given for its template ("items/~3/x" over "items/~/x").
 */
export function resolveNode(f: Frame, original: CompiledNode): CompiledNode {
	const replace = f.replace;
	if (replace === undefined) return original;
	const path = original.path;
	const found = replace.get(path) ?? replace.get(normalizePath(path));
	if (found === undefined) return original;
	return found.node.path === path ? found.node : found.at(original);
}
