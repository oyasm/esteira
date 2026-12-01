/**
 * Operations on the stages of a pipe: insert, move, remove and rename a step. Immutable and total: an
 * operation that cannot be done gives the spec as it was and the issues. Layer: ui-model
 */
import type { PipeSpec, SpecIssue } from "@esteira/core/spec";
import {
	done,
	indexIssue,
	issue,
	nameIssues,
	namesOf,
	needsOf,
	parallelOf,
	refused,
	renameKey,
	stageNames,
	stagePointer,
	withNeeds,
	withStages,
} from "./edit";
import { isStageSpec } from "./guards";
import { isRecord } from "./pointer";
import { readsName, rewriteStage } from "./rewrite";
import type { EditResult, StageSpec } from "./types";

function newStageIssues(
	stage: unknown,
	taken: ReadonlySet<string>,
	pointer: string,
): SpecIssue[] {
	if (!isStageSpec(stage) || Object.keys(stage).length === 0)
		return [
			issue(
				"invalid_shape",
				pointer,
				"a stage is an object with one key, or { parallel }",
			),
		];
	const names = Object.keys(
		stage.parallel && isRecord(stage.parallel) ? stage.parallel : stage,
	);
	if (!parallelOf(stage) && names.length !== 1)
		return [
			issue(
				"invalid_shape",
				pointer,
				"a stage needs exactly one key; use { parallel } for several",
			),
		];
	const seen = new Set(taken);
	return names.flatMap((name) => {
		const found = nameIssues(name, seen, pointer);
		seen.add(name);
		return found;
	});
}

/** Inserts a stage so that it ends up at index (0 to the number of stages). */
export function insertStage(
	spec: PipeSpec,
	index: number,
	stage: StageSpec,
): EditResult {
	const pointer = stagePointer(index);
	if (!Number.isInteger(index) || index < 0 || index > spec.stages.length)
		return refused(
			spec,
			issue(
				"invalid_shape",
				pointer,
				`cannot insert at ${index}: the pipe has ${spec.stages.length} stages`,
			),
		);
	const issues = newStageIssues(stage, namesOf(spec.stages), pointer);
	if (issues.length > 0) return refused(spec, ...issues);
	return done(withStages(spec, spec.stages.toSpliced(index, 0, stage)));
}

/** Moves the stage at from so that it ends up at index to (counted after taking it out). */
export function moveStage(
	spec: PipeSpec,
	from: number,
	to: number,
): EditResult {
	const bad = [
		...indexIssue(from, spec.stages.length, stagePointer(from)),
		...indexIssue(to, spec.stages.length, stagePointer(to)),
	];
	if (bad.length > 0) return refused(spec, ...bad);
	const moved = spec.stages[from];
	if (moved === undefined || from === to) return done(spec);
	return done(
		withStages(spec, spec.stages.toSpliced(from, 1).toSpliced(to, 0, moved)),
	);
}

/** Removes a stage; a pipe keeps at least one. */
export function removeStage(spec: PipeSpec, index: number): EditResult {
	const bad = indexIssue(index, spec.stages.length, stagePointer(index));
	if (bad.length > 0) return refused(spec, ...bad);
	if (spec.stages.length === 1)
		return refused(
			spec,
			issue("invalid_shape", "/stages", "a pipe needs at least one stage"),
		);
	return done(withStages(spec, spec.stages.toSpliced(index, 1)));
}

/** The stage with one of its steps under another name, keys in the same order. */
function renamedKey(stage: StageSpec, from: string, to: string): StageSpec {
	const group = parallelOf(stage);
	const swap = (name: string) => (name === from ? to : name);
	const renamed = group
		? withNeeds(
				{
					...group,
					parallel: renameKey(group.parallel, from, to),
				} as typeof group,
				Object.fromEntries(
					Object.entries(needsOf(group)).map(([key, list]) => [
						swap(key),
						list.map(swap),
					]),
				),
			)
		: renameKey(stage, from, to);
	return isStageSpec(renamed) ? renamed : stage;
}

/**
 * Renames a step of the pipe and every later read of it: the paths of templates, expressions, conditions
 * and of the nodes below them (as $parent.name inside a map item or an inline pipe).
 */
export function renameStep(
	spec: PipeSpec,
	from: string,
	to: string,
): EditResult {
	const index = spec.stages.findIndex((stage) =>
		stageNames(stage).includes(from),
	);
	if (index < 0)
		return refused(spec, issue("unknown_path", "/stages", `no step "${from}"`));
	const pointer = stagePointer(index);
	const issues =
		from === to ? [] : nameIssues(to, namesOf(spec.stages), pointer);
	if (issues.length > 0) return refused(spec, ...issues);
	const rewrite = (tokens: readonly string[], depth: number) =>
		readsName(tokens, depth, from) ? tokens.with(depth, to) : undefined;
	const stages = spec.stages.map((stage, at) => {
		if (at < index) return stage;
		if (at !== index) return rewriteStage(stage, rewrite);
		const renamed = renamedKey(stage, from, to);
		// Branches with needs read their ancestors' outputs as $name.
		return parallelOf(renamed)?.needs
			? rewriteStage(renamed, rewrite)
			: renamed;
	});
	return done(withStages(spec, stages));
}
