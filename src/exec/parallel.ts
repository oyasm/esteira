/**
 * Groups of nodes run side by side: the branches of a parallel stage and the items of a map. Every member
 * gets its own scope under the group. Async: members start in order, at most limit at a time; the first
 * failure aborts the siblings (child AbortController, reason = the member error), ends them "aborted", skips
 * the queued ones, drops late results and rejects at once with the original error. Sync: members run in
 * order. A member that settles (settle) never fails, so nothing is cancelled. A member that suspends (a wait
 * without its signal) cancels nothing either: the others run to their end (or suspend too), and then the group
 * passes the suspension on, unless a member failed, which fails the group as usual. The function that runs a
 * member comes from the engine, so this module does not import it. Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import { awaitLate } from "./compensate";
import type { MemberRunner } from "./driver";
import { closeScope, emitSkipped } from "./emit";
import { fail } from "./failure";
import { isRestored, restoreNode } from "./restore";
import { childScope, isAborted, onAbort, type Scope } from "./scope";
import type { Frame, State } from "./state";
import { isSuspension, type WaitSuspension } from "./suspension";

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
	if (isAborted(scope))
		return Promise.reject(
			fail(f, scope.signal.reason, group.owner, 1, "abort", scope),
		);
	const results: unknown[] = new Array(members.length);
	const status: Status[] = new Array(members.length).fill(QUEUED);
	const queue = membersToRun(f, scope, members, results, status);
	if (queue.length === 0) return Promise.resolve(results);
	return new Promise<unknown[]>((resolve, reject) => {
		const ac = new AbortController();
		launch({
			f,
			members,
			scope,
			run,
			results,
			limit: limitOf(group, queue.length),
			ac,
			status,
			scopes: new Array(members.length),
			works: f.done ? new Array(members.length) : undefined,
			queue,
			next: 0,
			running: 0,
			failed: false,
			suspension: undefined,
			left: queue.length,
			resolve,
			reject,
			detach: onAbort(scope, () => ac.abort(scope.signal.reason)),
		});
	});
}

/** How many members may run at once: 1 for a group of a sync pipe (mounted in an async one), else its limit. */
function limitOf(group: Group, queued: number): number {
	if (group.owner.mode === "sync") return 1;
	return Math.max(1, Math.min(group.limit, queued));
}

/** Where a member is: not started yet, started and not settled, or done (settled, restored or skipped). */
type Status = 0 | 1 | 2;
const QUEUED: Status = 0;
const RUNNING: Status = 1;
const DONE: Status = 2;

/**
 * One async group while it runs. Plain arrays by member index rather than sets and maps: a group is created
 * for every parallel stage and map of every run.
 */
interface GroupRun {
	readonly f: Frame;
	readonly members: readonly CompiledNode[];
	readonly scope: Scope;
	readonly run: MemberRunner;
	readonly results: unknown[];
	readonly limit: number;
	/** Aborts the siblings when a member fails or the parent aborts. */
	readonly ac: AbortController;
	readonly status: Status[];
	/** The scope of each running member. */
	readonly scopes: (Scope | undefined)[];
	/** The work of each started member, kept only when the run compensates (see failGroup). */
	readonly works: Promise<unknown>[] | undefined;
	/** Indexes of the members to run, in order; next is the first one not started. */
	readonly queue: readonly number[];
	next: number;
	running: number;
	failed: boolean;
	/** The first suspension of a member: the group passes it on once every member is done. */
	suspension: WaitSuspension | undefined;
	left: number;
	readonly resolve: (results: unknown[]) => void;
	readonly reject: (error: unknown) => void;
	/** Stops listening to the parent signal. */
	readonly detach: () => void;
}

/** The indexes of the members to run; restored ones go straight to results (and are done). */
function membersToRun(
	f: Frame,
	scope: Scope,
	members: readonly CompiledNode[],
	results: unknown[],
	status: Status[],
): number[] {
	const queue: number[] = [];
	for (let i = 0; i < members.length; i++) {
		const member = members[i];
		if (member === undefined) continue;
		if (isRestored(f, scope, member)) {
			results[i] = restoreNode(f, scope, member);
			status[i] = DONE;
		} else queue.push(i);
	}
	return queue;
}

/** Starts queued members until the limit is reached or the queue is empty. */
function launch(g: GroupRun): void {
	while (!g.failed && g.running < g.limit && g.next < g.queue.length) {
		const i = g.queue[g.next++];
		const member = i === undefined ? undefined : g.members[i];
		if (i === undefined || member === undefined) return;
		if (g.ac.signal.aborted) {
			failGroup(g, fail(g.f, g.ac.signal.reason, member, 1, "abort", g.scope));
			return;
		}
		startMember(g, i, member);
	}
}

function startMember(g: GroupRun, i: number, member: CompiledNode): void {
	const inner = childScope(g.scope, g.ac.signal);
	g.status[i] = RUNNING;
	g.scopes[i] = inner;
	g.running++;
	let started: Promise<unknown>;
	try {
		started = Promise.resolve(g.run(member, i, inner));
	} catch (error) {
		started = Promise.reject(error);
	}
	if (g.works) g.works[i] = started;
	started.then(
		(value) => memberDone(g, i, value),
		(error) => {
			if (!settle(g, i)) return;
			if (isSuspension(error)) {
				g.suspension ??= error;
				next(g);
			} else failGroup(g, error);
		},
	);
}

/** A member that resolved: stores its output, then ends the group or starts the next member. */
function memberDone(g: GroupRun, i: number, value: unknown): void {
	if (!settle(g, i)) return;
	g.results[i] = value;
	next(g);
}

/** One member less: starts the next one, or ends the group (suspended when a member suspended). */
function next(g: GroupRun): void {
	if (--g.left > 0) {
		launch(g);
		return;
	}
	g.detach();
	if (g.suspension) g.reject(g.suspension);
	else g.resolve(g.results);
}

/** Forgets a settled member; false when the group already failed (late results are dropped). */
function settle(g: GroupRun, i: number): boolean {
	if (g.failed) return false;
	g.status[i] = DONE;
	g.scopes[i] = undefined;
	g.running--;
	return true;
}

/**
 * Fails the group at once: ends the running members "aborted", skips the queued ones, aborts them all. A
 * running member may still complete (it ignores the abort): its result is dropped, but the run waits for it
 * before compensating, so its effect is undone too.
 */
function failGroup(g: GroupRun, error: unknown): void {
	g.failed = true;
	g.detach();
	for (let j = 0; j < g.members.length; j++) {
		const member = g.members[j];
		const open = g.scopes[j];
		if (open) {
			closeScope(g.f, open);
			const work = g.works?.[j];
			if (work && member !== undefined) awaitLate(g.f, member, work);
		} else if (member !== undefined && g.status[j] === QUEUED)
			emitSkipped(g.f, g.scope, member);
		g.status[j] = DONE;
		g.scopes[j] = undefined;
	}
	g.ac.abort(error);
	g.reject(error);
}

/**
 * Sync group: members run in order; the first failure skips the remaining ones. A suspended member skips
 * nothing: the group throws the suspension after the last member.
 */
export function runGroupSync(
	f: Frame,
	group: Group,
	scope: Scope,
	run: MemberRunner,
): unknown[] {
	const members = group.members;
	const results: unknown[] = new Array(members.length);
	let suspension: WaitSuspension | undefined;
	for (const [i, member] of members.entries()) {
		if (isRestored(f, scope, member)) {
			results[i] = restoreNode(f, scope, member);
			continue;
		}
		try {
			if (isAborted(scope))
				throw fail(f, scope.signal.reason, member, 1, "abort", scope);
			results[i] = run(member, i, scope);
		} catch (error) {
			if (isSuspension(error)) {
				suspension ??= error;
				continue;
			}
			for (const rest of members.slice(i + 1)) {
				if (!isRestored(f, scope, rest)) emitSkipped(f, scope, rest);
			}
			throw error;
		}
	}
	if (suspension) throw suspension;
	return results;
}
