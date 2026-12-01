/**
 * The work of a node by kind, for one attempt: the function of a step, a mounted pipe, the case of a
 * strategy, the target of a when, the branches of a parallel group, the items of a map. Layer: exec.
 */
import type {
	CompiledNode,
	NodeKind,
	NodeMap,
	ParallelNode,
	PipeNode,
	StrategyNode,
} from "../domain/node";
import { decideWhen, invoke } from "./call";
import { choose } from "./choose";
import type { Driver } from "./driver";
import { runMap } from "./map";
import { byName, type GroupNeeds, needsGraph } from "./parallel";
import { presetCase } from "./restore";
import { isClosed, type Scope } from "./scope";
import { runSequence, type StageRunner } from "./sequence";
import type { Frame, Level } from "./state";
import { chain, type Maybe } from "./util";
import { runWait } from "./wait";

/** The runners of the engine that the work of a node calls back; passed in, so the modules stay acyclic. */
export interface Runners {
	/** A stage of a mounted pipe's level. */
	readonly any: StageRunner;
	/** A parallel branch: its output enters the state. */
	readonly stage: StageRunner;
	/** The case a strategy chose: the strategy holds its output. */
	readonly unrecorded: StageRunner;
	/** A branch of a group with settle: its outcome, never its failure, enters the state. */
	readonly settled: StageRunner;
}

/** The work of one attempt of a node of one kind (of any kind by default). */
export type Work<N extends CompiledNode = CompiledNode> = (
	r: Runners,
	d: Driver,
	f: Frame,
	node: N,
	level: Level,
	scope: Scope,
	attempt: number,
) => Maybe<unknown>;

/**
 * The work of each kind. Exhaustive over NodeKind, so a new kind fails to compile until it runs. A step and
 * a when run as targets (no events of their own beyond the node's); see runTarget.
 */
const WORK: { readonly [K in NodeKind]: Work<NodeMap[K]> } = {
	step: runTarget,
	when: runTarget,
	pipe: runNested,
	strategy: runStrategy,
	parallel: runParallel,
	map: runMap,
	wait: runWait,
};

function workOf<K extends NodeKind>(
	node: NodeMap[K] & { readonly kind: K },
): Work<NodeMap[K]> {
	return WORK[node.kind];
}

/** The work of a node, by kind, for one attempt. */
export function body(
	r: Runners,
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	return workOf(node)(r, d, f, node, level, scope, attempt);
}

/**
 * Runs a node as the body of another one, without events of its own: the function of a step, the pipe
 * of { run: pipe }, the target of a when.
 */
export function runTarget(
	r: Runners,
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	d.admitNode(f, node, attempt, scope);
	switch (node.kind) {
		case "step":
			if (node.fn)
				return invoke(d, f, node.fn, node, level, scope, attempt, "step");
			return runTarget(r, d, f, node.target, level, scope, attempt);
		case "when":
			return chain(decideWhen(d, f, node, level, scope, attempt), (ok) =>
				ok ? runTarget(r, d, f, node.target, level, scope, attempt) : undefined,
			);
		default:
			return body(r, d, f, node, level, scope, attempt);
	}
}

/**
 * A parallel group: every branch gets the state before the group (a branch with needs, that state plus the
 * outputs of what it needs, directly or not); the output is the branches by name.
 */
function runParallel(
	r: Runners,
	d: Driver,
	f: Frame,
	node: ParallelNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	if (node.needs)
		return runParallelNeeds(r, d, f, node, node.needs, level, scope);
	const runner = node.settle ? r.settled : r.stage;
	const members = node.stages;
	return chain(
		d.group(
			f,
			{ owner: node, members, limit: node.concurrency ?? members.length },
			scope,
			(branch, _index, inner) => runner(d, f, branch, level, inner),
		),
		(results) => byName(members, results),
	);
}

/** A parallel group with needs: the members wait for what they need, and get its outputs in their state. */
function runParallelNeeds(
	r: Runners,
	d: Driver,
	f: Frame,
	node: ParallelNode,
	needs: NonNullable<ParallelNode["needs"]>,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
	const runner = node.settle ? r.settled : r.stage;
	const members = node.stages;
	const graph = needsGraph(node, needs);
	const group: GroupNeeds = {
		graph,
		keep: node.settle
			? (member, outcome, inner) => keepOutcome(d, f, member, outcome, inner)
			: undefined,
	};
	return chain(
		d.group(
			f,
			{
				owner: node,
				members,
				limit: node.concurrency ?? members.length,
				needs: group,
			},
			scope,
			(branch, index, inner, results) =>
				runner(
					d,
					f,
					branch,
					branchLevel(level, members, graph.ancestors[index], results),
					inner,
				),
		),
		(results) => byName(members, results),
	);
}

/**
 * The level of a branch: the level of the group itself when the branch needs nothing (no copy), else a copy
 * of its state with the output (the outcome, with settle) of every branch it needs, directly or not.
 */
function branchLevel(
	level: Level,
	members: readonly CompiledNode[],
	ancestors: readonly number[] | undefined,
	results: readonly unknown[],
): Level {
	if (ancestors === undefined || ancestors.length === 0) return level;
	const state = { ...level.state };
	for (const j of ancestors) {
		const member = members[j];
		if (member !== undefined) state[member.name] = results[j];
	}
	return {
		state,
		parent: level.parent,
		pipe: level.pipe,
		...(level.index !== undefined ? { index: level.index } : {}),
		...(level.item ? { item: level.item } : {}),
	};
}

/** The outcome of a branch skipped by a dependency, checkpointed like the outcome of any settled branch. */
function keepOutcome(
	d: Driver,
	f: Frame,
	member: CompiledNode,
	outcome: unknown,
	scope: Scope,
): Maybe<unknown> {
	const checkpoint = f.checkpoint;
	if (!checkpoint || isClosed(scope)) return outcome;
	return chain(
		d.checkpoint(f, checkpoint, member, outcome, 0, scope),
		() => outcome,
	);
}

/**
 * A mounted pipe: a new state { input } each time (so a retry starts clean); ctx.parent is the outer state.
 * Mounted in the level of a map item, a pipe without from gets the item, and the parent is the state around
 * the map.
 */
function runNested(
	r: Runners,
	d: Driver,
	f: Frame,
	node: PipeNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	const parent = level.item ? level.parent : level.state;
	const enter = (entry: unknown) =>
		runSequence(
			d,
			f,
			node.stages,
			{
				state: { input: entry },
				parent,
				pipe: node.pipe ?? level.pipe,
				...(level.index !== undefined ? { index: level.index } : {}),
			},
			scope,
			0,
			r.any,
		);
	if (!node.select) return enter(level.item ? level.state.input : level.state);
	return chain(
		invoke(d, f, node.select, node, level, scope, attempt, "select"),
		enter,
	);
}

/** A strategy: the case of the key from its selector, or the case resume kept. */
function runStrategy(
	r: Runners,
	d: Driver,
	f: Frame,
	node: StrategyNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	const runKey = (key: string) =>
		r.unrecorded(d, f, choose(f, scope, node, key, attempt), level, scope);
	const preset = presetCase(f, scope, node);
	if (preset !== undefined) return runKey(preset);
	return chain(
		invoke(d, f, node.selector, node, level, scope, attempt, "choice"),
		(value) => runKey(typeof value === "string" ? value : String(value)),
	);
}
