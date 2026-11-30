/**
 * Operations on the blocks inside a stage: add and remove a branch of a parallel stage, rename a case of a
 * strategy and replace a node by another. Immutable and total, like the ones in stage-ops. Layer: ui-model
 */

import type { PipeSpec } from "@esteira/core/spec";
import {
	done,
	freeStepName,
	indexIssue,
	issue,
	parallelOf,
	refused,
	renameKey,
	stagePointer,
	withStages,
} from "./edit";
import { isPipeSpec } from "./guards";
import {
	child,
	childPointer,
	isRecord,
	parsePointer,
	updateAt,
} from "./pointer";
import { selectBlock, shapeOf } from "./select";
import type { EditResult, NodeSpec } from "./types";

const NOT_NODES: readonly string[] = ["root", "stage", "parallel"];

/** The parallel stage at index, or the issues that say why there is none. */
function groupAt(spec: PipeSpec, index: number) {
	const bad = indexIssue(index, spec.stages.length, stagePointer(index));
	const group = bad.length > 0 ? undefined : parallelOf(spec.stages[index]);
	if (group) return { group };
	return {
		issues:
			bad.length > 0
				? bad
				: [
						issue(
							"invalid_shape",
							stagePointer(index),
							"this stage is not parallel",
						),
					],
	};
}

/** Adds a branch (a null value unless node is given) to the parallel stage at index, under a free name. */
export function addBranch(
	spec: PipeSpec,
	index: number,
	node: NodeSpec = { value: null },
): EditResult {
	const { group, issues } = groupAt(spec, index);
	if (!group) return refused(spec, ...(issues ?? []));
	const name = freeStepName(spec, "branch");
	const next = { ...group, parallel: { ...group.parallel, [name]: node } };
	return done(withStages(spec, spec.stages.with(index, next)));
}

/** Removes a branch of the parallel stage at index; a group keeps at least one (unwrap it to get rid of it). */
export function removeBranch(
	spec: PipeSpec,
	index: number,
	name: string,
): EditResult {
	const { group, issues } = groupAt(spec, index);
	const pointer = stagePointer(index);
	if (!group) return refused(spec, ...(issues ?? []));
	if (!Object.hasOwn(group.parallel, name))
		return refused(spec, issue("unknown_path", pointer, `no branch "${name}"`));
	if (Object.keys(group.parallel).length === 1)
		return refused(
			spec,
			issue(
				"invalid_shape",
				pointer,
				"a parallel stage needs at least one branch",
			),
		);
	const rest = Object.entries(group.parallel).filter(([key]) => key !== name);
	const next = { ...group, parallel: Object.fromEntries(rest) };
	return done(withStages(spec, spec.stages.with(index, next)));
}

/** Renames a case of the strategy at pointer (the key only; the order of the cases stays). */
export function renameCase(
	spec: PipeSpec,
	pointer: string,
	from: string,
	to: string,
): EditResult {
	const block = selectBlock(spec, pointer);
	const tokens = parsePointer(pointer);
	const cases = block ? child(block.value, "cases") : undefined;
	const at = childPointer(pointer, "cases");
	if (block?.kind !== "strategy" || !tokens || !isRecord(cases))
		return refused(spec, issue("invalid_shape", pointer, "no strategy here"));
	if (!Object.hasOwn(cases, from))
		return refused(spec, issue("unknown_path", at, `no case "${from}"`));
	if (from === to) return done(spec);
	if (to === "" || Object.hasOwn(cases, to))
		return refused(
			spec,
			issue("invalid_shape", at, `the case "${to}" cannot be used`),
		);
	const rename = (current: unknown) =>
		isRecord(current) ? renameKey(current, from, to) : undefined;
	const next = updateAt(spec, [...tokens, "cases"], rename, isPipeSpec);
	return next
		? done(next)
		: refused(spec, issue("invalid_shape", at, "no such block"));
}

/** Puts node in place of the node at pointer (a step, a branch, a case, a run, an otherwise). */
export function replaceNode(
	spec: PipeSpec,
	pointer: string,
	node: NodeSpec,
): EditResult {
	const block = selectBlock(spec, pointer);
	const tokens = parsePointer(pointer);
	if (!block || !tokens || NOT_NODES.includes(block.kind))
		return refused(spec, issue("invalid_shape", pointer, "no node here"));
	if (shapeOf(node) === undefined)
		return refused(spec, issue("invalid_shape", pointer, "not a node"));
	const next = updateAt(spec, tokens, () => node, isPipeSpec);
	return next
		? done(next)
		: refused(spec, issue("invalid_shape", pointer, "no such block"));
}
