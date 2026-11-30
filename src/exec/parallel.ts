/**
 * The parallel stage: every branch gets the state from before the group and becomes a named step.
 * Async: branches start in declaration order, at most concurrency at a time; the first failure aborts the
 * siblings (child AbortController, reason = the branch error), ends them "aborted", skips the queued ones,
 * drops late results and rejects at once with the original error. Sync: branches run in order.
 * The function that runs a branch comes from the engine, so this module does not import it. Layer: exec.
 */
import type { CompiledNode, ParallelNode } from "../domain/node";
import type { BranchRunner } from "./driver";
import { closeScope, emitSkipped } from "./emit";
import { fail } from "./failure";
import { isRestored, restoreNode } from "./restore";
import { branchScope, type Scope } from "./scope";
import type { Frame, Level, State } from "./state";

function collect(branches: readonly CompiledNode[], results: unknown[]): State {
	const out: State = {};
	branches.forEach((branch, i) => {
		out[branch.name] = results[i];
	});
	return out;
}

/** Async parallel, with the concurrency limit of the group and cancellation of the siblings. */
export function runParallel(
	f: Frame,
	group: ParallelNode,
	level: Level,
	scope: Scope,
	runBranch: BranchRunner,
): Promise<State> {
	const branches = group.stages;
	if (scope.signal.aborted)
		return Promise.reject(
			fail(f, scope.signal.reason, group, 1, "abort", scope),
		);
	const results: unknown[] = new Array(branches.length);
	const queued = new Set<number>();
	const queue: [number, CompiledNode][] = [];
	branches.forEach((branch, i) => {
		if (isRestored(f, scope, branch))
			results[i] = restoreNode(f, scope, branch);
		else {
			queued.add(i);
			queue.push([i, branch]);
		}
	});
	if (queue.length === 0) return Promise.resolve(collect(branches, results));
	const limit =
		group.mode === "sync"
			? 1
			: Math.max(1, Math.min(group.concurrency ?? queue.length, queue.length));
	const ac = new AbortController();
	const onParentAbort = () => ac.abort(scope.signal.reason);
	scope.signal.addEventListener("abort", onParentAbort, { once: true });

	return new Promise<State>((resolve, reject) => {
		/** Scopes of the branches that started and did not settle, by index. */
		const running = new Map<number, Scope>();
		const pending = queue[Symbol.iterator]();
		let failed = false;
		let left = queue.length;
		const finish = () =>
			scope.signal.removeEventListener("abort", onParentAbort);
		const failNow = (error: unknown) => {
			failed = true;
			finish();
			branches.forEach((branch, j) => {
				const open = running.get(j);
				if (open) closeScope(f, open);
				else if (queued.has(j)) emitSkipped(f, scope, branch);
			});
			running.clear();
			queued.clear();
			ac.abort(error);
			reject(error);
		};
		const settle = (i: number) => {
			running.delete(i);
			return !failed;
		};
		const launch = () => {
			while (!failed && running.size < limit) {
				const item = pending.next();
				if (item.done) return;
				const [i, branch] = item.value;
				if (ac.signal.aborted) {
					failNow(fail(f, ac.signal.reason, branch, 1, "abort", scope));
					return;
				}
				const inner = branchScope(scope, ac.signal);
				queued.delete(i);
				running.set(i, inner);
				let started: Promise<unknown>;
				try {
					started = Promise.resolve(runBranch(branch, level, inner));
				} catch (error) {
					started = Promise.reject(error);
				}
				started.then(
					(value) => {
						if (!settle(i)) return;
						results[i] = value;
						if (--left === 0) {
							finish();
							resolve(collect(branches, results));
						} else launch();
					},
					(error) => {
						if (settle(i)) failNow(error);
					},
				);
			}
		};
		launch();
	});
}

/** Sync parallel: branches run in declaration order; the first failure skips the remaining ones. */
export function runParallelSync(
	f: Frame,
	group: ParallelNode,
	level: Level,
	scope: Scope,
	runBranch: BranchRunner,
): State {
	const branches = group.stages;
	const results: unknown[] = new Array(branches.length);
	for (const [i, branch] of branches.entries()) {
		if (isRestored(f, scope, branch)) {
			results[i] = restoreNode(f, scope, branch);
			continue;
		}
		try {
			if (scope.signal.aborted)
				throw fail(f, scope.signal.reason, branch, 1, "abort", scope);
			results[i] = runBranch(branch, level, scope);
		} catch (error) {
			for (const rest of branches.slice(i + 1)) {
				if (!isRestored(f, scope, rest)) emitSkipped(f, scope, rest);
			}
			throw error;
		}
	}
	return collect(branches, results);
}
