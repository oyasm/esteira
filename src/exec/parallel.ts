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
import { childScope, type Scope } from "./scope";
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
	const queue = branchesToRun(f, scope, branches, results);
	if (queue.length === 0) return Promise.resolve(collect(branches, results));
	return new Promise<State>((resolve, reject) => {
		const ac = new AbortController();
		const onParentAbort = () => ac.abort(scope.signal.reason);
		scope.signal.addEventListener("abort", onParentAbort, { once: true });
		launch({
			f,
			branches,
			level,
			scope,
			runBranch,
			results,
			limit: limitOf(group, queue.length),
			ac,
			queued: new Set(queue.map(([i]) => i)),
			running: new Map(),
			pending: queue[Symbol.iterator](),
			failed: false,
			left: queue.length,
			resolve,
			reject,
			detach: () => scope.signal.removeEventListener("abort", onParentAbort),
		});
	});
}

/** One async parallel group while it runs. */
interface GroupRun {
	readonly f: Frame;
	readonly branches: readonly CompiledNode[];
	readonly level: Level;
	readonly scope: Scope;
	readonly runBranch: BranchRunner;
	readonly results: unknown[];
	readonly limit: number;
	/** Aborts the siblings when a branch fails or the parent aborts. */
	readonly ac: AbortController;
	/** Indexes of the branches not started yet. */
	readonly queued: Set<number>;
	/** Scopes of the branches that started and did not settle, by index. */
	readonly running: Map<number, Scope>;
	readonly pending: Iterator<[number, CompiledNode]>;
	failed: boolean;
	left: number;
	readonly resolve: (state: State) => void;
	readonly reject: (error: unknown) => void;
	/** Stops listening to the parent signal. */
	readonly detach: () => void;
}

/** The branches to run, with their index; restored ones go straight to results. */
function branchesToRun(
	f: Frame,
	scope: Scope,
	branches: readonly CompiledNode[],
	results: unknown[],
): [number, CompiledNode][] {
	const queue: [number, CompiledNode][] = [];
	branches.forEach((branch, i) => {
		if (isRestored(f, scope, branch))
			results[i] = restoreNode(f, scope, branch);
		else queue.push([i, branch]);
	});
	return queue;
}

/** How many branches may run at once: 1 for a sync group, else concurrency, all by default. */
function limitOf(group: ParallelNode, queued: number): number {
	if (group.mode === "sync") return 1;
	return Math.max(1, Math.min(group.concurrency ?? queued, queued));
}

/** Starts queued branches until the limit is reached or the queue is empty. */
function launch(g: GroupRun): void {
	while (!g.failed && g.running.size < g.limit) {
		const item = g.pending.next();
		if (item.done) return;
		const [i, branch] = item.value;
		if (g.ac.signal.aborted) {
			failGroup(g, fail(g.f, g.ac.signal.reason, branch, 1, "abort", g.scope));
			return;
		}
		startBranch(g, i, branch);
	}
}

function startBranch(g: GroupRun, i: number, branch: CompiledNode): void {
	const inner = childScope(g.scope, g.ac.signal);
	g.queued.delete(i);
	g.running.set(i, inner);
	let started: Promise<unknown>;
	try {
		started = Promise.resolve(g.runBranch(branch, g.level, inner));
	} catch (error) {
		started = Promise.reject(error);
	}
	started.then(
		(value) => branchDone(g, i, value),
		(error) => {
			if (settle(g, i)) failGroup(g, error);
		},
	);
}

/** A branch that resolved: stores its output, then resolves the group or starts the next branch. */
function branchDone(g: GroupRun, i: number, value: unknown): void {
	if (!settle(g, i)) return;
	g.results[i] = value;
	if (--g.left > 0) launch(g);
	else {
		g.detach();
		g.resolve(collect(g.branches, g.results));
	}
}

/** Forgets a settled branch; false when the group already failed (late results are dropped). */
function settle(g: GroupRun, i: number): boolean {
	g.running.delete(i);
	return !g.failed;
}

/** Fails the group at once: ends the running branches "aborted", skips the queued ones, aborts them all. */
function failGroup(g: GroupRun, error: unknown): void {
	g.failed = true;
	g.detach();
	g.branches.forEach((branch, j) => {
		const open = g.running.get(j);
		if (open) closeScope(g.f, open);
		else if (g.queued.has(j)) emitSkipped(g.f, g.scope, branch);
	});
	g.running.clear();
	g.queued.clear();
	g.ac.abort(error);
	g.reject(error);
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
