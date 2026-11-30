/**
 * Outputs and checkpoints: the map of every output that entered a state, kept in step with the checkpoint
 * calls, the point handed to the checkpoint and the call itself. Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import { fail } from "./failure";
import type { Checkpoint, Internal } from "./hooks";
import type { Scope } from "./scope";
import { EMPTY_TRAIL, type Frame, markFatal } from "./state";
import { isThenable, type Maybe, tryChain } from "./util";

/** The checkpoint of a run, once the engine has checked that there is one. */
export type CheckpointFn = NonNullable<Internal["checkpoint"]>;

/** Changes outputs after the pending checkpoint calls, so outputs never changes during one. */
export function updateOutputs(
	f: Frame,
	change: (outputs: Map<string, unknown>) => void,
): void {
	const outputs = f.outputs;
	if (!outputs) return;
	if (f.queue) f.queue = f.queue.then(() => change(outputs));
	else change(outputs);
}

/** Removes the outputs below a node (its nested steps and cases), when the node starts again. */
export function clearBelow(f: Frame, node: CompiledNode): void {
	if (!f.outputs) return;
	const nested = `${node.path}/`;
	const cases = `${node.path}:`;
	updateOutputs(f, (outputs) => {
		for (const path of [...outputs.keys()])
			if (path.startsWith(nested) || path.startsWith(cases))
				outputs.delete(path);
	});
}

/** The checkpoint point after node completed with out; also records out in the outputs. */
function checkpointPoint(
	f: Frame,
	outputs: Map<string, unknown>,
	node: CompiledNode,
	out: unknown,
): Checkpoint {
	outputs.set(node.path, out);
	return {
		runId: f.runId,
		pipe: f.pipe,
		input: f.input,
		completed: node.path,
		outputs,
		trail: f.trail ?? EMPTY_TRAIL,
	};
}

/**
 * Calls the checkpoint after node completed and keeps the snapshot it returns. adopt says what a thenable
 * snapshot means in the mode of the run. An error stops the run: marked with phase "snapshot" and the
 * path of the node, and never retried.
 */
export function saveCheckpoint(
	f: Frame,
	checkpoint: CheckpointFn,
	node: CompiledNode,
	out: unknown,
	attempts: number,
	scope: Scope,
	adopt: (snapshot: PromiseLike<unknown>) => Maybe<unknown>,
): Maybe<void> {
	return tryChain(
		() => {
			const snapshot = checkpoint(
				checkpointPoint(f, f.outputs ?? new Map(), node, out),
			);
			return isThenable(snapshot) ? adopt(snapshot) : snapshot;
		},
		(snapshot) => {
			f.lastSnapshot = snapshot;
		},
		(error) => {
			markFatal(f, error);
			throw fail(f, error, node, attempts, "snapshot", scope);
		},
	);
}
