/**
 * Starting somewhere else than the beginning: runFrom (a top-level path and a state) and resume (restored
 * outputs, kept choices). Restored values and preset choices are ignored inside a retried attempt.
 * Layer: exec.
 */
import { kindOf } from "../domain/kinds";
import type { CompiledNode, CompiledPipe } from "../domain/node";
import { updateOutputs } from "./checkpoint";
import { emitRestored } from "./emit";
import type { Internal } from "./hooks";
import type { Scope } from "./scope";
import type { Frame, State } from "./state";

/** Index of the top-level stage where runFrom starts (a parallel branch starts its whole group). */
function stageIndex(pipe: CompiledPipe, path: string): number {
	const index = pipe.root.stages.findIndex((stage) =>
		kindOf(stage)
			.entries(stage)
			.some((entry) => entry.path === path),
	);
	if (index >= 0) return index;
	throw new RangeError(
		`esteira: "${path}" is not a top-level step of pipe "${pipe.name}"`,
	);
}

/**
 * The index of the top-level stage a run starts at: 0, or the stage of runFrom. Checked before the state
 * is built, so a bad path throws before anything is recorded.
 */
export function startIndex(f: Frame, internal: Internal | undefined): number {
	const startAt = internal?.startAt;
	return startAt ? stageIndex(f.pipe, startAt.path) : 0;
}

/**
 * The state a run starts with: { input }, or a copy of the state given to runFrom. Returns the state alone
 * (the index comes from startIndex) so that the plain run allocates nothing around it.
 */
export function initialState(
	f: Frame,
	input: unknown,
	internal: Internal | undefined,
): State {
	const startAt = internal?.startAt;
	if (!startAt) return { input };
	const state: State = { ...startAt.state };
	if (f.outputs) {
		for (const key of Object.keys(state))
			if (key !== "input") f.outputs.set(key, state[key]);
	}
	return state;
}

/** A restored node (resume): read by presence in internal.restored. */
export function isRestored(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): boolean {
	return (
		f.restored !== undefined && !scope.noRestore && f.restored.has(node.path)
	);
}

/** Ends a restored node and returns its value, which enters the state and the outputs. */
export function restoreNode(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): unknown {
	const value = f.restored?.get(node.path);
	emitRestored(f, scope, node, value);
	updateOutputs(f, (outputs) => outputs.set(node.path, value));
	return value;
}

/** A when whose path is in internal.choices runs its target without calling the predicate. */
export function presetWhen(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): boolean {
	return !scope.noRestore && f.choices?.has(node.path) === true;
}

/** The strategy case kept by resume, if any. */
export function presetCase(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
): string | undefined {
	return scope.noRestore ? undefined : f.choices?.get(node.path);
}
