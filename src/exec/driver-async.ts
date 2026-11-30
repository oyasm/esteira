/**
 * The async mode: thenables from user code are awaited, attempts can time out and wait before a retry,
 * the members of a group (parallel branches, map items) run at the same time, and checkpoint calls are serialized on f.queue so
 * the outputs never change during one. Layer: exec.
 */
import type { CompiledPipe } from "../domain/node";
import { saveCheckpoint } from "./checkpoint";
import type { Driver } from "./driver";
import type { AnyRunOptions, Internal } from "./hooks";
import { runGroup } from "./parallel";
import { withTimeout } from "./policy";
import { run } from "./run";
import { noop } from "./util";

const asyncDriver: Driver = {
	mode: "async",
	/**
	 * Every node outside the inline fast path settles on a later microtask, as in a promise-based walk:
	 * an abort right after run() stops before the next node, events after the first node:start reach the
	 * observers after run() returns, concurrent runs and parallel branches interleave node by node.
	 */
	pace: (value) => Promise.resolve(value),
	inline: () => true,
	admitNode: noop,
	admitThenable: noop,
	timeout: withTimeout,
	group: runGroup,
	checkpoint(f, checkpoint, node, out, attempts, scope) {
		const call = () =>
			saveCheckpoint(f, checkpoint, node, out, attempts, scope, adopt);
		const done = (f.queue ?? Promise.resolve()).then(call);
		f.queue = done.then(noop, noop);
		return done;
	},
};

const adopt = (snapshot: PromiseLike<unknown>) => snapshot;

/** Runs a compiled pipe. Rejects with the original error of the failing node, unwrapped. */
export function execute(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
): Promise<unknown> {
	try {
		return Promise.resolve(run(asyncDriver, pipe, input, options, internal));
	} catch (error) {
		return Promise.reject(error);
	}
}
