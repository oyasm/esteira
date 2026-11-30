/**
 * Operations that change the shape of a block: group stages in parallel, split a group, turn a step into a
 * map and set a policy. Immutable and total, like the ones in stage-ops. Layer: ui-model
 */
import type { PipeSpec } from "esteira/spec";
import {
	done,
	indexIssue,
	issue,
	parallelOf,
	refused,
	stagePointer,
	withStages,
} from "./edit";
import { isRecord, parsePointer, updateAt } from "./pointer";
import { readsName, readsOf, rewriteStage } from "./rewrite";
import { selectBlock } from "./select";
import type {
	BlockKind,
	EditResult,
	NodeSpec,
	PolicyPatch,
	StageSpec,
} from "./types";

/** The stage is a single step: the name and its node. */
function singleStep(stage: StageSpec): [string, NodeSpec] | undefined {
	const [entry] = Object.entries(stage);
	return !parallelOf(stage) && entry !== undefined ? entry : undefined;
}

function contiguous(indices: readonly number[]): boolean {
	return indices.every(
		(index, at) => at === 0 || index === (indices[at - 1] ?? 0) + 1,
	);
}

/** The first wrapped stage that reads a step of an earlier wrapped one: branches of a group cannot see each other. */
function siblingRead(
	stages: readonly StageSpec[],
	indices: readonly number[],
): number | undefined {
	return indices.find((index, at) => {
		const earlier = indices
			.slice(0, at)
			.flatMap((i) => Object.keys(stages[i] ?? {}));
		return readsOf(stages[index] as StageSpec).some((read) =>
			earlier.some((name) => readsName(read.tokens, read.depth, name)),
		);
	});
}

function wrapIssues(spec: PipeSpec, indices: readonly number[]) {
	const bad = indices.flatMap((index) =>
		indexIssue(index, spec.stages.length, stagePointer(index)),
	);
	if (bad.length > 0) return bad;
	if (indices.length === 0)
		return [issue("invalid_shape", "/stages", "nothing to wrap")];
	if (!contiguous(indices))
		return [
			issue(
				"invalid_shape",
				"/stages",
				"only stages next to each other can be wrapped",
			),
		];
	const multi = indices.find(
		(index) => singleStep(spec.stages[index] as StageSpec) === undefined,
	);
	if (multi !== undefined)
		return [
			issue(
				"invalid_shape",
				stagePointer(multi),
				"a parallel stage cannot be wrapped again",
			),
		];
	const reads = siblingRead(spec.stages, indices);
	return reads === undefined
		? []
		: [
				issue(
					"unknown_path",
					stagePointer(reads),
					"this step reads a step wrapped before it, and branches cannot see each other",
				),
			];
}

/** Groups the stages at indices (next to each other, one step each) in one parallel stage, at the first one's place. */
export function wrapInParallel(
	spec: PipeSpec,
	indices: readonly number[],
): EditResult {
	const sorted = [...new Set(indices)].sort((a, b) => a - b);
	const issues = wrapIssues(spec, sorted);
	const [first] = sorted;
	if (issues.length > 0 || first === undefined) return refused(spec, ...issues);
	const branches = Object.fromEntries(
		sorted.flatMap((index) => Object.entries(spec.stages[index] ?? {})),
	);
	const stages = spec.stages.toSpliced(first, sorted.length, {
		parallel: branches,
	});
	return done(withStages(spec, stages));
}

/** Splits a parallel stage into one stage per branch, in order; not with settle (the branches would stop being outcomes). */
export function unwrapParallel(spec: PipeSpec, index: number): EditResult {
	const bad = indexIssue(index, spec.stages.length, stagePointer(index));
	if (bad.length > 0) return refused(spec, ...bad);
	const group = parallelOf(spec.stages[index] as StageSpec);
	if (!group)
		return refused(
			spec,
			issue("invalid_shape", stagePointer(index), "this stage is not parallel"),
		);
	if (group.settle)
		return refused(
			spec,
			issue(
				"invalid_policy",
				stagePointer(index),
				"a group with settle gives outcomes ({ ok, value }): remove settle first",
			),
		);
	const singles = Object.entries(group.parallel).map(([name, node]) => ({
		[name]: node,
	}));
	return done(withStages(spec, spec.stages.toSpliced(index, 1, ...singles)));
}

/** Why a step cannot become a map: it is not one step, or it reads the pipe's own parent. */
function mapIssues(stage: StageSpec | undefined, index: number) {
	const pointer = stagePointer(index);
	if (stage === undefined)
		return [issue("invalid_shape", pointer, "no such stage")];
	if (!singleStep(stage))
		return [
			issue(
				"invalid_shape",
				pointer,
				"only a stage with one step becomes a map",
			),
		];
	return readsOf(stage).some((read) =>
		readsName(read.tokens, read.depth, "parent"),
	)
		? [
				issue(
					"unknown_path",
					pointer,
					"this step reads $parent, which a map item can no longer reach",
				),
			]
		: [];
}

/**
 * Turns the step of a stage into a map over itemsExpr (a path or an expression) that runs the step once per
 * item. What the step read as $name it now reads as $parent.name, because inside the map $input is the item.
 */
export function convertToMap(
	spec: PipeSpec,
	index: number,
	itemsExpr: unknown,
): EditResult {
	const stage = spec.stages[index];
	const issues = mapIssues(stage, index);
	const items =
		typeof itemsExpr === "string"
			? itemsExpr.startsWith("$")
			: isRecord(itemsExpr);
	if (!items)
		issues.push(
			issue(
				"invalid_path",
				stagePointer(index),
				"the items are a path ($list) or an expression",
			),
		);
	const step = stage === undefined ? undefined : singleStep(stage);
	if (issues.length > 0 || stage === undefined || step === undefined)
		return refused(spec, ...issues);
	const inside = rewriteStage(stage, (tokens, depth) =>
		tokens.slice(0, depth).every((token) => token === "parent")
			? [...tokens.slice(0, depth), "parent", ...tokens.slice(depth)]
			: undefined,
	);
	const [name] = step;
	const node = Object.values(inside)[0];
	const mapped = { [name]: { map: itemsExpr, run: node } } as StageSpec;
	return done(withStages(spec, spec.stages.toSpliced(index, 1, mapped)));
}

const POLICY: readonly string[] = [
	"retry",
	"timeout",
	"capture",
	"codec",
	"snapshot",
	"undo",
];
const ALLOWED: Partial<Record<BlockKind, readonly string[]>> = {
	use: POLICY,
	pipe: POLICY,
	when: POLICY,
	value: ["capture", "codec", "snapshot", "undo"],
	map: ["retry", "timeout", "capture", "concurrency", "settle"],
	parallel: ["concurrency", "settle"],
};

function applyPolicy(block: unknown, patch: PolicyPatch): unknown {
	const next: Record<string, unknown> = { ...(isRecord(block) ? block : {}) };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) delete next[key];
		else next[key] = value;
	}
	return next;
}

/**
 * Sets (or, with undefined, removes) policy keys on the node or the parallel stage at pointer. A key the
 * block does not take (a retry on a value, a timeout on a wait) is an issue.
 */
export function setPolicy(
	spec: PipeSpec,
	pointer: string,
	patch: PolicyPatch,
): EditResult {
	const block = selectBlock(spec, pointer);
	const tokens = parsePointer(pointer);
	const allowed = block ? ALLOWED[block.kind] : undefined;
	if (!block || !tokens || !allowed)
		return refused(
			spec,
			issue(
				"invalid_shape",
				pointer,
				"no node or parallel stage here takes a policy",
			),
		);
	const refusedKeys = Object.keys(patch).filter(
		(key) => !allowed.includes(key),
	);
	if (refusedKeys.length > 0)
		return refused(
			spec,
			issue(
				"invalid_policy",
				pointer,
				`a ${block.kind} does not take ${refusedKeys.join(", ")}`,
			),
		);
	const next = updateAt(spec, tokens, (current) => applyPolicy(current, patch));
	return next
		? done(next)
		: refused(spec, issue("invalid_shape", pointer, "no such block"));
}
