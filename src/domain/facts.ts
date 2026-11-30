/**
 * Static facts about a compiled pipe that decide how its runs are set up (whether a run records the trail,
 * may suspend, compensates). Worked out once when the pipe is compiled and kept on it, so that starting a
 * run reads three fields instead of walking the tree or a cache. Layer: domain.
 */
import { kindOf } from "./kinds";
import { type CompiledNode, undoOf } from "./node";

/** @internal */
export interface PipeFacts {
	/** Some function declares the ctx parameter, so ctx.trail must be recorded. */
	readonly usesCtx: boolean;
	/** Some node is a wait: the run may suspend, so its trail is recorded. */
	readonly waits: boolean;
	/** Some node has an undo: a failed run compensates. */
	readonly undos: boolean;
}

/** @internal The facts of the tree below root (map templates included). */
export function factsOf(root: CompiledNode): PipeFacts {
	return Object.freeze({
		usesCtx: declaresCtx(root),
		waits: hasWait(root),
		undos: hasUndo(root),
	});
}

const takesCtx = (fn: ((...args: never[]) => unknown) | undefined): boolean =>
	fn !== undefined && fn.length >= 2;

/** @internal True when the node is a wait or holds one (map templates included). */
export function hasWait(node: CompiledNode): boolean {
	return node.kind === "wait" || kindOf(node).children(node).some(hasWait);
}

/** @internal True when the node or a node below it has an undo (map templates included). */
export function hasUndo(node: CompiledNode): boolean {
	return (
		undoOf(node) !== undefined || kindOf(node).children(node).some(hasUndo)
	);
}

/** @internal True when a function of the node or of a node below it declares the ctx parameter. */
export function declaresCtx(node: CompiledNode): boolean {
	const kind = kindOf(node);
	return (
		kind.functions(node).some(takesCtx) || kind.children(node).some(declaresCtx)
	);
}
