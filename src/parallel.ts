/**
 * The parallel stage: every branch gets the state from before the group and becomes a named step.
 * Async: branches start in declaration order, at most concurrency at a time; the first failure aborts the
 * siblings (child AbortController, reason = the branch error), ends them "aborted", skips the queued ones,
 * drops late results and rejects at once with the original error. Sync: branches run in order.
 * The function that runs a branch comes as a parameter, so this module does not import the executors.
 */
import type { CompiledNode } from "./compile";
import {
	childScope,
	closeScope,
	emitSkipped,
	type Frame,
	fail,
	isRestored,
	type Level,
	restoreNode,
	type Scope,
} from "./frame";

/** Runs one branch to its end (restore, gate, events, policy, checkpoint) and returns its output. */
export type BranchRunner = (
	node: CompiledNode,
	level: Level,
	scope: Scope,
) => Promise<unknown>;
export type BranchRunnerSync = (
	node: CompiledNode,
	level: Level,
	scope: Scope,
) => unknown;

function collect(
	branches: readonly CompiledNode[],
	results: unknown[],
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (let i = 0; i < branches.length; i++)
		out[(branches[i] as CompiledNode).name] = results[i];
	return out;
}

const QUEUED = 0;
const RUNNING = 1;
const DONE = 2;

export function runParallel(
	f: Frame,
	group: CompiledNode,
	level: Level,
	scope: Scope,
	runBranch: BranchRunner,
): Promise<Record<string, unknown>> {
	const branches = group.stages ?? [];
	const n = branches.length;
	if (scope.signal.aborted)
		return Promise.reject(
			fail(f, scope.signal.reason, group, 1, "abort", scope),
		);
	const results: unknown[] = new Array(n);
	const status: number[] = new Array(n).fill(QUEUED);
	const scopes: (Scope | undefined)[] = new Array(n);
	const queue: number[] = [];
	for (let i = 0; i < n; i++) {
		const branch = branches[i] as CompiledNode;
		if (isRestored(f, scope, branch)) {
			results[i] = restoreNode(f, scope, branch);
			status[i] = DONE;
		} else queue.push(i);
	}
	if (queue.length === 0) return Promise.resolve(collect(branches, results));
	const limit =
		group.mode === "sync"
			? 1
			: Math.max(1, Math.min(group.concurrency ?? queue.length, queue.length));
	const ac = new AbortController();
	const onParentAbort = () => ac.abort(scope.signal.reason);
	scope.signal.addEventListener("abort", onParentAbort, { once: true });

	return new Promise<Record<string, unknown>>((resolve, reject) => {
		let failed = false;
		let running = 0;
		let next = 0;
		let left = queue.length;
		const finish = () =>
			scope.signal.removeEventListener("abort", onParentAbort);
		const failNow = (error: unknown, culprit: number) => {
			failed = true;
			finish();
			for (let j = 0; j < n; j++) {
				if (j === culprit) continue;
				if (status[j] === RUNNING) closeScope(f, scopes[j] as Scope);
				else if (status[j] === QUEUED)
					emitSkipped(f, scope, branches[j] as CompiledNode);
				status[j] = DONE;
			}
			ac.abort(error);
			reject(error);
		};
		const launch = () => {
			while (!failed && running < limit && next < queue.length) {
				const i = queue[next++] as number;
				const branch = branches[i] as CompiledNode;
				if (ac.signal.aborted) {
					failNow(fail(f, ac.signal.reason, branch, 1, "abort", scope), -1);
					return;
				}
				const branchScope = childScope(scope, ac.signal);
				scopes[i] = branchScope;
				status[i] = RUNNING;
				running++;
				let started: Promise<unknown>;
				try {
					started = runBranch(branch, level, branchScope);
				} catch (error) {
					started = Promise.reject(error);
				}
				started.then(
					(value) => {
						if (failed) return;
						results[i] = value;
						status[i] = DONE;
						running--;
						if (--left === 0) {
							finish();
							resolve(collect(branches, results));
						} else launch();
					},
					(error) => {
						if (failed) return;
						status[i] = DONE;
						failNow(error, i);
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
	group: CompiledNode,
	level: Level,
	scope: Scope,
	runBranch: BranchRunnerSync,
): Record<string, unknown> {
	const branches = group.stages ?? [];
	const results: unknown[] = new Array(branches.length);
	for (let i = 0; i < branches.length; i++) {
		const branch = branches[i] as CompiledNode;
		if (isRestored(f, scope, branch)) {
			results[i] = restoreNode(f, scope, branch);
			continue;
		}
		try {
			if (scope.signal.aborted)
				throw fail(f, scope.signal.reason, branch, 1, "abort", scope);
			results[i] = runBranch(branch, level, scope);
		} catch (error) {
			for (let j = i + 1; j < branches.length; j++) {
				const rest = branches[j] as CompiledNode;
				if (!isRestored(f, scope, rest)) emitSkipped(f, scope, rest);
			}
			throw error;
		}
	}
	return collect(branches, results);
}
