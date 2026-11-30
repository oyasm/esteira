/**
 * The sync mode: the same walk without promises. Retry is immediate, branches run in declaration order,
 * the signal is checked between nodes, and anything async that reaches it (a thenable from user code or
 * from the checkpoint, a timeout, an async node) throws EsteiraError "sync-violation". Layer: exec.
 */

import { EsteiraError } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import { saveCheckpoint } from "./checkpoint";
import type { Driver } from "./driver";
import { fail } from "./failure";
import type { AnyRunOptions, Internal } from "./hooks";
import { runParallelSync } from "./parallel";
import { run } from "./run";
import { noop } from "./util";

const syncDriver: Driver = {
	mode: "sync",
	pace: (value) => value,
	inline: (node) => node.mode === "sync",
	admitNode(f, node, attempt, scope) {
		if (node.mode !== "sync")
			throw fail(
				f,
				new EsteiraError("sync-violation", {
					path: node.path,
					reason: "async-node",
				}),
				node,
				attempt,
				"step",
				scope,
			);
	},
	/** Throws EsteiraError "sync-violation" "promise" for a thenable, after silencing its rejection. */
	admitThenable(f, value, node, attempt, phase, scope) {
		value.then(undefined, noop);
		throw fail(
			f,
			new EsteiraError("sync-violation", {
				path: node.path,
				reason: "promise",
			}),
			node,
			attempt,
			phase,
			scope,
		);
	},
	timeout: undefined,
	parallel: runParallelSync,
	checkpoint: (f, checkpoint, node, out, attempts, scope) =>
		saveCheckpoint(f, checkpoint, node, out, attempts, scope, (snapshot) => {
			snapshot.then(undefined, noop);
			throw new EsteiraError("sync-violation", {
				path: node.path,
				reason: "promise",
			});
		}),
};

/** Runs a compiled pipe synchronously and returns its output. Throws the original error, unwrapped. */
export function executeSync(
	pipe: CompiledPipe,
	input: unknown,
	options: AnyRunOptions,
	internal?: Internal,
): unknown {
	return run(syncDriver, pipe, input, options, internal);
}
