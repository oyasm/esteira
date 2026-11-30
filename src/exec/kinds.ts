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
import { byName } from "./parallel";
import { presetCase } from "./restore";
import type { Scope } from "./scope";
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

/** A parallel group: every branch gets the state before the group; the output is the branches by name. */
function runParallel(
	r: Runners,
	d: Driver,
	f: Frame,
	node: ParallelNode,
	level: Level,
	scope: Scope,
): Maybe<unknown> {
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
