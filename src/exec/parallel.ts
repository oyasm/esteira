/**
 * Groups of nodes run side by side: the branches of a parallel stage and the items of a map. Every member
 * gets its own scope under the group. Async: members start in order, at most limit at a time; the first
 * failure aborts the siblings (child AbortController, reason = the member error), ends them "aborted", skips
 * the queued ones, drops late results and rejects at once with the original error. Sync: members run in
 * order. A member that settles (settle) never fails, so nothing is cancelled. The function that runs a member
 * comes from the engine, so this module does not import it. Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import type { MemberRunner } from "./driver";
import { closeScope, emitSkipped } from "./emit";
import { fail } from "./failure";
import { isRestored, restoreNode } from "./restore";
import { childScope, type Scope } from "./scope";
import type { Frame, State } from "./state";

/** What a group runs: its owner (where an abort is marked), its members in order, and how many at once. */
export interface Group {
	readonly owner: CompiledNode;
	readonly members: readonly CompiledNode[];
	/** At most this many members run at the same time (async only). */
	readonly limit: number;
}

/** The output of a parallel stage: the result of each branch under its name. */
export function byName(
	branches: readonly CompiledNode[],
	results: readonly unknown[],
): State {
	const out: State = {};
	branches.forEach((branch, i) => {
		out[branch.name] = results[i];
	});
	return out;
}

/** Async group, with its concurrency limit and the cancellation of the siblings. */
export function runGroup(
	f: Frame,
	group: Group,
	scope: Scope,
	run: MemberRunner,
): Promise<unknown[]> {
	const members = group.members;
	if (scope.signal.aborted)
		return Promise.reject(
			fail(f, scope.signal.reason, group.owner, 1, "abort", scope),
		);
	const results: unknown[] = new Array(members.length);
	const queue = membersToRun(f, scope, members, results);
	if (queue.length === 0) return Promise.resolve(results);
	return new Promise<unknown[]>((resolve, reject) => {
		const ac = new AbortController();
		const onParentAbort = () => ac.abort(scope.signal.reason);
		scope.signal.addEventListener("abort", onParentAbort, { once: true });
		launch({
			f,
			members,
			scope,
			run,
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

/** How many members may run at once: 1 for a group of a sync pipe (mounted in an async one), else its limit. */
function limitOf(group: Group, queued: number): number {
	if (group.owner.mode === "sync") return 1;
	return Math.max(1, Math.min(group.limit, queued));
}

/** One async group while it runs. */
interface GroupRun {
	readonly f: Frame;
	readonly members: readonly CompiledNode[];
	readonly scope: Scope;
	readonly run: MemberRunner;
	readonly results: unknown[];
	readonly limit: number;
	/** Aborts the siblings when a member fails or the parent aborts. */
	readonly ac: AbortController;
	/** Indexes of the members not started yet. */
	readonly queued: Set<number>;
	/** Scopes of the members that started and did not settle, by index. */
	readonly running: Map<number, Scope>;
	readonly pending: Iterator<[number, CompiledNode]>;
	failed: boolean;
	left: number;
	readonly resolve: (results: unknown[]) => void;
	readonly reject: (error: unknown) => void;
	/** Stops listening to the parent signal. */
	readonly detach: () => void;
}

/** The members to run, with their index; restored ones go straight to results. */
function membersToRun(
	f: Frame,
	scope: Scope,
	members: readonly CompiledNode[],
	results: unknown[],
): [number, CompiledNode][] {
	const queue: [number, CompiledNode][] = [];
	members.forEach((member, i) => {
		if (isRestored(f, scope, member))
			results[i] = restoreNode(f, scope, member);
		else queue.push([i, member]);
	});
	return queue;
}

/** Starts queued members until the limit is reached or the queue is empty. */
function launch(g: GroupRun): void {
	while (!g.failed && g.running.size < g.limit) {
		const next = g.pending.next();
		if (next.done) return;
		const [i, member] = next.value;
		if (g.ac.signal.aborted) {
			failGroup(g, fail(g.f, g.ac.signal.reason, member, 1, "abort", g.scope));
			return;
		}
		startMember(g, i, member);
	}
}

function startMember(g: GroupRun, i: number, member: CompiledNode): void {
	const inner = childScope(g.scope, g.ac.signal);
	g.queued.delete(i);
	g.running.set(i, inner);
	let started: Promise<unknown>;
	try {
		started = Promise.resolve(g.run(member, i, inner));
	} catch (error) {
		started = Promise.reject(error);
	}
	started.then(
		(value) => memberDone(g, i, value),
		(error) => {
			if (settle(g, i)) failGroup(g, error);
		},
	);
}

/** A member that resolved: stores its output, then resolves the group or starts the next member. */
function memberDone(g: GroupRun, i: number, value: unknown): void {
	if (!settle(g, i)) return;
	g.results[i] = value;
	if (--g.left > 0) launch(g);
	else {
		g.detach();
		g.resolve(g.results);
	}
}

/** Forgets a settled member; false when the group already failed (late results are dropped). */
function settle(g: GroupRun, i: number): boolean {
	g.running.delete(i);
	return !g.failed;
}

/** Fails the group at once: ends the running members "aborted", skips the queued ones, aborts them all. */
function failGroup(g: GroupRun, error: unknown): void {
	g.failed = true;
	g.detach();
	g.members.forEach((member, j) => {
		const open = g.running.get(j);
		if (open) closeScope(g.f, open);
		else if (g.queued.has(j)) emitSkipped(g.f, g.scope, member);
	});
	g.running.clear();
	g.queued.clear();
	g.ac.abort(error);
	g.reject(error);
}

/** Sync group: members run in order; the first failure skips the remaining ones. */
export function runGroupSync(
	f: Frame,
	group: Group,
	scope: Scope,
	run: MemberRunner,
): unknown[] {
	const members = group.members;
	const results: unknown[] = new Array(members.length);
	for (const [i, member] of members.entries()) {
		if (isRestored(f, scope, member)) {
			results[i] = restoreNode(f, scope, member);
			continue;
		}
		try {
			if (scope.signal.aborted)
				throw fail(f, scope.signal.reason, member, 1, "abort", scope);
			results[i] = run(member, i, scope);
		} catch (error) {
			for (const rest of members.slice(i + 1)) {
				if (!isRestored(f, scope, rest)) emitSkipped(f, scope, rest);
			}
			throw error;
		}
	}
	return results;
}
