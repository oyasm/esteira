/**
 * The async mode: thenables from user code are awaited, attempts can time out and wait before a retry,
 * branches of a parallel group run at the same time, and checkpoint calls are serialized on f.queue so
 * the outputs never change during one. Layer: exec.
 */
import type { CompiledPipe } from "../domain/node";
import type { AnyRunOptions, Internal } from "../runtime";
import { saveCheckpoint } from "./checkpoint";
import type { Driver } from "./driver";
import { runParallel } from "./parallel";
import { withTimeout } from "./policy";
import { run } from "./run";
import { noop } from "./util";

const asyncDriver: Driver = {
	mode: "async",
	/**
	 * Inside a parallel branch, a node's work settles on a later microtask, as in a promise-based walk:
	 * a branch of sync steps does not run to its end before its async siblings get a turn.
	 */
	pace: (value, scope) => (scope.concurrent ? Promise.resolve(value) : value),
	inline: () => true,
	admitNode: noop,
	admitThenable: noop,
	timeout: withTimeout,
	parallel: runParallel,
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
