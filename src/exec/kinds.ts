/**
 * The work of a node by kind, for one attempt: the function of a step, a mounted pipe, the case of a
 * strategy, the target of a when, the branches of a parallel group. Layer: exec.
 */
import type { CompiledNode, PipeNode, StrategyNode } from "../domain/node";
import { decideWhen, invoke } from "./call";
import { choose } from "./choose";
import type { Driver } from "./driver";
import { presetCase } from "./restore";
import type { Scope } from "./scope";
import { runSequence, type StageRunner } from "./sequence";
import type { Frame, Level } from "./state";
import { chain, type Maybe } from "./util";

/** The runners of the engine that the work of a node calls back; passed in, so the modules stay acyclic. */
export interface Runners {
	/** A stage of a mounted pipe's level. */
	readonly any: StageRunner;
	/** A parallel branch: its output enters the state. */
	readonly stage: StageRunner;
	/** The case a strategy chose: the strategy holds its output. */
	readonly unrecorded: StageRunner;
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
	switch (node.kind) {
		case "step":
		case "when":
			return runTarget(r, d, f, node, level, scope, attempt);
		case "pipe":
			return runNested(r, d, f, node, level, scope, attempt);
		case "strategy":
			return runStrategy(r, d, f, node, level, scope, attempt);
		case "parallel":
			return d.parallel(f, node, level, scope, (branch, inner, s) =>
				r.stage(d, f, branch, inner, s),
			);
	}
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

/** A mounted pipe: a new state { input } each time (so a retry starts clean); ctx.parent is the outer state. */
function runNested(
	r: Runners,
	d: Driver,
	f: Frame,
	node: PipeNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	const enter = (entry: unknown) =>
		runSequence(
			d,
			f,
			node.stages,
			{
				state: { input: entry },
				parent: level.state,
				pipe: node.pipe ?? level.pipe,
			},
			scope,
			0,
			r.any,
		);
	if (!node.select) return enter(level.state);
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
