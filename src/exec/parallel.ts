/**
 * Groups of nodes run side by side: the branches of a parallel stage and the items of a map. Every member
 * gets its own scope under the group. Async: members start in order, at most limit at a time; the first
 * failure aborts the siblings (child AbortController, reason = the member error), ends them "aborted", skips
 * the queued ones, drops late results and rejects at once with the original error. Sync: members run in
 * order. A member that settles (settle) never fails, so nothing is cancelled. A member that suspends (a wait
 * without its signal) cancels nothing either: the others run to their end (or suspend too), and then the group
 * passes the suspension on, unless a member failed, which fails the group as usual. The function that runs a
 * member comes from the engine, so this module does not import it.
 * needs (parallel groups only): a member starts once every member it needs is done with success (restored ones
 * count), the ready ones in declaration order, at most limit at a time; sync runs them in a stable topological
 * order. With settle, a member whose outcome is { ok: false } skips its descendants, which enter the results as
 * { ok: false, error: EsteiraError "dependency" }; a suspended member holds its descendants (no node:end, they
 * run on resume). A group without needs takes none of these paths. Layer: exec.
 */
import { EsteiraError } from "../domain/errors";
import type { CompiledNode, ParallelNode } from "../domain/node";
import { awaitLate } from "./compensate";
import type { MemberRunner } from "./driver";
import { closeScope, emitSkipped } from "./emit";
import { fail } from "./failure";
import { isRestored, restoreNode } from "./restore";
import { childScope, isAborted, onAbort, type Scope } from "./scope";
import type { Frame, State } from "./state";
import { isSuspension, type WaitSuspension } from "./suspension";
import { isThenable, type Maybe } from "./util";

/** What a group runs: its owner (where an abort is marked), its members in order, and how many at once. */
export interface Group {
	readonly owner: CompiledNode;
	readonly members: readonly CompiledNode[];
	/** At most this many members run at the same time (async only). */
	readonly limit: number;
	/** The needs between the members (a parallel group that declares needs); absent otherwise. */
	readonly needs?: GroupNeeds;
}

/** The needs of a parallel group, by member index, worked out once per compiled group (needsGraph). */
export interface NeedsGraph {
	/** The members each member needs directly. */
	readonly parents: readonly (readonly number[])[];
	/** Everything each member needs, directly or not, in declaration order: what its state holds. */
	readonly ancestors: readonly (readonly number[])[];
	/**
	 * The members that need each member, directly or not, in topological order. A member waits for all its
	 * ancestors, not only its parents: on resume a parent may be restored while an ancestor runs again.
	 */
	readonly descendants: readonly (readonly number[])[];
	/** A stable topological order: each member after what it needs, ties broken by declaration order. */
	readonly order: readonly number[];
}

/** What a group with needs runs with. */
export interface GroupNeeds {
	readonly graph: NeedsGraph;
	/**
	 * With settle: keeps the outcome of a member skipped because what it needs did not complete (its checkpoint)
	 * and gives it back. Absent without settle, where a failure fails the whole group.
	 */
	readonly keep:
		| ((member: CompiledNode, outcome: unknown, scope: Scope) => Maybe<unknown>)
		| undefined;
}

const graphs = new WeakMap<ParallelNode, NeedsGraph>();

/** The needs graph of a group that declares needs, built on first use and cached per compiled node. */
export function needsGraph(
	node: ParallelNode,
	needs: NonNullable<ParallelNode["needs"]>,
): NeedsGraph {
	let found = graphs.get(node);
	if (!found) {
		found = buildGraph(node.stages, needs);
		graphs.set(node, found);
	}
	return found;
}

function buildGraph(
	members: readonly CompiledNode[],
	needs: Readonly<Record<string, readonly string[]>>,
): NeedsGraph {
	const index = new Map(members.map((member, i) => [member.name, i]));
	const parents = members.map((member) =>
		(needs[member.name] ?? []).flatMap((name) => {
			const at = index.get(name);
			return at === undefined ? [] : [at];
		}),
	);
	const ancestors = parents.map((list) => {
		const seen = new Set<number>();
		const visit = (at: readonly number[]) => {
			for (const p of at)
				if (!seen.has(p)) {
					seen.add(p);
					visit(parents[p] ?? []);
				}
		};
		visit(list);
		return [...seen].sort((a, b) => a - b);
	});
	const order: number[] = [];
	const placed = new Array<boolean>(members.length).fill(false);
	while (order.length < members.length) {
		const i = parents.findIndex(
			(list, j) => !placed[j] && list.every((p) => placed[p]),
		);
		if (i < 0) break; // a cycle: the declaration refuses it
		placed[i] = true;
		order.push(i);
	}
	const descendants: number[][] = members.map(() => []);
	for (const i of order)
		for (const a of ancestors[i] ?? []) descendants[a]?.push(i);
	return { parents, ancestors, descendants, order };
}

/** True for the outcome of a settled member that did not complete: { ok: false, ... }. */
function isFailedOutcome(value: unknown): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { ok?: unknown }).ok === false
	);
}

/** The outcome of a member that did not run because the members it needs (by name) did not complete. */
function dependencyOutcome(member: CompiledNode, needs: string[]): unknown {
	return {
		ok: false,
		error: new EsteiraError("dependency", { path: member.path, needs }),
	};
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
	const needs = group.needs;
	return new Promise<unknown[]>((resolve, reject) => {
		const ac = new AbortController();
		const g: GroupRun = {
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
			needs,
			waiting: needs ? new Array(members.length).fill(0) : undefined,
			bad: needs?.keep ? new Array(members.length).fill(false) : undefined,
			resolve,
			reject,
			detach: onAbort(scope, () => ac.abort(scope.signal.reason)),
		};
		if (needs) prepareNeeds(g, needs);
		advance(g);
	});
}

/** How many members may run at once: 1 for a group of a sync pipe (mounted in an async one), else its limit. */
function limitOf(group: Group, queued: number): number {
	if (group.owner.mode === "sync") return 1;
	return Math.max(1, Math.min(group.limit, queued));
}

/**
 * Where a member is: not started yet, started and not settled, done (settled, restored or skipped), or held
 * (needs: something it needs suspended, so it waits for the resume without ending).
 */
type Status = 0 | 1 | 2 | 3;
const QUEUED: Status = 0;
const RUNNING: Status = 1;
const DONE: Status = 2;
const HELD: Status = 3;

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
	/** Members still to end (or to be held): the group ends when it reaches 0. */
	left: number;
	/** The needs of the group, when it has some; the two arrays below exist only then. */
	readonly needs: GroupNeeds | undefined;
	/** By member: how many of the members it needs are not done with success yet (0: ready). */
	readonly waiting: number[] | undefined;
	/** With settle: the members whose outcome is { ok: false } (failed, or skipped by a dependency). */
	readonly bad: boolean[] | undefined;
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

/**
 * Counts what each queued member waits for (restored members are done) and, with settle, skips the descendants
 * of the restored members whose outcome is { ok: false }.
 */
function prepareNeeds(g: GroupRun, needs: GroupNeeds): void {
	const { ancestors } = needs.graph;
	const waiting = g.waiting ?? [];
	for (let i = 0; i < g.members.length; i++) {
		if (g.status[i] !== QUEUED) continue;
		let count = 0;
		for (const a of ancestors[i] ?? []) if (g.status[a] !== DONE) count++;
		waiting[i] = count;
	}
	const bad = g.bad;
	if (!bad) return;
	for (let i = 0; i < g.members.length; i++)
		if (g.status[i] === DONE && isFailedOutcome(g.results[i])) bad[i] = true;
	for (let i = 0; i < g.members.length; i++) if (bad[i]) skipDependents(g, i);
}

/** Starts queued members until the limit is reached or the queue is empty. */
function launch(g: GroupRun): void {
	if (g.needs) {
		launchReady(g);
		return;
	}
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

/** needs: starts the ready members (all they need done with success), in declaration order, up to the limit. */
function launchReady(g: GroupRun): void {
	const waiting = g.waiting ?? [];
	for (let i = 0; i < g.members.length; i++) {
		if (g.failed || g.running >= g.limit) return;
		const member = g.members[i];
		if (g.status[i] !== QUEUED || waiting[i] !== 0 || member === undefined)
			continue;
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
		started = Promise.resolve(g.run(member, i, inner, g.results));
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
				if (g.needs) hold(g, i);
				next(g);
			} else failGroup(g, error);
		},
	);
}

/** A member that resolved: stores its output, then ends the group or starts the next member. */
function memberDone(g: GroupRun, i: number, value: unknown): void {
	if (!settle(g, i)) return;
	g.results[i] = value;
	if (g.needs) release(g, i, value);
	next(g);
}

/**
 * needs: a member done with value frees the members that need it, or, when its outcome is { ok: false }
 * (settle), skips them.
 */
function release(g: GroupRun, i: number, value: unknown): void {
	if (g.bad && isFailedOutcome(value)) {
		g.bad[i] = true;
		skipDependents(g, i);
		return;
	}
	const waiting = g.waiting ?? [];
	for (const d of g.needs?.graph.descendants[i] ?? [])
		waiting[d] = (waiting[d] ?? 1) - 1;
}

/**
 * The names a "dependency" outcome gives: what member c needs directly that failed or was skipped, or, when
 * that is restored (resume), what it needs through it.
 */
function failedNeeds(
	graph: NeedsGraph,
	members: readonly CompiledNode[],
	c: number,
	isBad: (j: number) => boolean,
): string[] {
	const direct = (graph.parents[c] ?? []).filter(isBad);
	const found =
		direct.length > 0 ? direct : (graph.ancestors[c] ?? []).filter(isBad);
	return found.map((j) => members[j]?.name ?? "");
}

/**
 * settle: every queued or held member that needs member i (directly or not) is skipped, in topological order:
 * node:end "skipped" and, in the results, { ok: false, error: EsteiraError "dependency" }. The outcome is kept
 * (checkpointed) like any settled outcome; the group waits for that before it ends. A failure wins over a
 * suspension, as in sync: a held member (something else it needs suspended) is skipped too, and counted in
 * left again, since hold took it out.
 */
function skipDependents(g: GroupRun, i: number): void {
	const needs = g.needs;
	const bad = g.bad;
	if (!needs?.keep || !bad) return;
	const isBad = (j: number) => bad[j] === true;
	for (const c of needs.graph.descendants[i] ?? []) {
		const member = g.members[c];
		const at = g.status[c];
		if ((at !== QUEUED && at !== HELD) || member === undefined) continue;
		if (at === HELD) g.left++;
		g.status[c] = DONE;
		bad[c] = true;
		const names = failedNeeds(needs.graph, g.members, c, isBad);
		emitSkipped(g.f, g.scope, member);
		let kept: Maybe<unknown>;
		try {
			kept = needs.keep(member, dependencyOutcome(member, names), g.scope);
		} catch (error) {
			failGroup(g, error);
			return;
		}
		if (isThenable(kept))
			Promise.resolve(kept).then(
				(value) => {
					if (g.failed) return;
					g.results[c] = value;
					next(g);
				},
				(error) => {
					if (!g.failed) failGroup(g, error);
				},
			);
		else {
			g.results[c] = kept;
			g.left--;
		}
	}
}

/**
 * needs: member i suspended, so what needs it (directly or not) cannot run in this run: held, without
 * node:end, and no longer counted in left. They run on resume, once the wait has its signal.
 */
function hold(g: GroupRun, i: number): void {
	for (const c of g.needs?.graph.descendants[i] ?? []) {
		if (g.status[c] !== QUEUED) continue;
		g.status[c] = HELD;
		g.left--;
	}
}

/** One member less: starts the next one, or ends the group (suspended when a member suspended). */
function next(g: GroupRun): void {
	g.left--;
	advance(g);
}

/** Starts what can start, or ends the group when nothing is left (suspended when a member suspended). */
function advance(g: GroupRun): void {
	if (g.failed) return;
	if (g.left > 0) {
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
		} else if (
			member !== undefined &&
			(g.status[j] === QUEUED || g.status[j] === HELD)
		)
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
	if (group.needs) return runGroupSyncNeeds(f, group, group.needs, scope, run);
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
			results[i] = run(member, i, scope, results);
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

/**
 * How a member of a sync group with needs ended: ok; bad (its outcome is { ok: false } with settle, or a
 * dependency skipped it); suspended; or held (something it needs suspended: it did not run, no node:end).
 */
type Ended = 1 | 2 | 3 | 4;
const ENDED_OK: Ended = 1;
const ENDED_BAD: Ended = 2;
const SUSPENDED: Ended = 3;
const HELD_SYNC: Ended = 4;

/**
 * Sync group with needs: members run in the topological order of the graph. A member that needs a Bad one is
 * skipped with the "dependency" outcome (settle), one that needs a suspended or held one is held. The first
 * failure (no settle) skips what did not run yet, held members included.
 */
function runGroupSyncNeeds(
	f: Frame,
	group: Group,
	needs: GroupNeeds,
	scope: Scope,
	run: MemberRunner,
): unknown[] {
	const { members } = group;
	const graph = needs.graph;
	const { order, ancestors } = graph;
	const keep = needs.keep;
	const results: unknown[] = new Array(members.length);
	const ended: (Ended | undefined)[] = new Array(members.length);
	const outcome = (value: unknown) =>
		keep && isFailedOutcome(value) ? ENDED_BAD : ENDED_OK;
	let suspension: WaitSuspension | undefined;
	for (const [k, i] of order.entries()) {
		const member = members[i];
		if (member === undefined) continue;
		if (isRestored(f, scope, member)) {
			results[i] = restoreNode(f, scope, member);
			ended[i] = outcome(results[i]);
			continue;
		}
		const above = ancestors[i] ?? [];
		const isBad = (j: number) => ended[j] === ENDED_BAD;
		if (keep && above.some(isBad)) {
			emitSkipped(f, scope, member);
			const names = failedNeeds(graph, members, i, isBad);
			results[i] = keep(member, dependencyOutcome(member, names), scope);
			ended[i] = ENDED_BAD;
			continue;
		}
		if (above.some((j) => ended[j] === SUSPENDED || ended[j] === HELD_SYNC)) {
			ended[i] = HELD_SYNC;
			continue;
		}
		try {
			if (isAborted(scope))
				throw fail(f, scope.signal.reason, member, 1, "abort", scope);
			results[i] = run(member, i, scope, results);
			ended[i] = outcome(results[i]);
		} catch (error) {
			if (isSuspension(error)) {
				suspension ??= error;
				ended[i] = SUSPENDED;
				continue;
			}
			for (const [l, j] of order.entries()) {
				const rest = members[j];
				if (rest === undefined) continue;
				const pending =
					l > k ? !isRestored(f, scope, rest) : ended[j] === HELD_SYNC;
				if (pending) emitSkipped(f, scope, rest);
			}
			throw error;
		}
	}
	if (suspension) throw suspension;
	return results;
}
