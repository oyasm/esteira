/**
 * What every block operation shares: the result of an edit, the stages of a spec and the rules of step names.
 * Layer: ui-model
 */
import type { PipeSpec, SpecIssue } from "esteira/spec";
import { formatPointer, isRecord } from "./pointer";
import type { EditResult, ParallelStage, StageSpec } from "./types";

type Code = SpecIssue["code"];

export const done = (spec: PipeSpec): EditResult => ({ spec, issues: [] });

/** The edit that did not happen: the spec as it was and what stopped it. */
export const refused = (
	spec: PipeSpec,
	...issues: SpecIssue[]
): EditResult => ({
	spec,
	issues,
});

export const issue = (
	code: Code,
	pointer: string,
	message: string,
): SpecIssue => ({
	code,
	pointer,
	message,
});

export const withStages = (
	spec: PipeSpec,
	stages: readonly StageSpec[],
): PipeSpec => ({
	...spec,
	stages,
});

export const stagePointer = (index: number): string =>
	formatPointer(["stages", index]);

export function parallelOf(stage: StageSpec): ParallelStage | undefined {
	return isRecord(stage.parallel) ? (stage as ParallelStage) : undefined;
}

/** The step names a stage declares: its key, or the branches of a parallel group. */
export function stageNames(stage: StageSpec): string[] {
	const group = parallelOf(stage);
	return Object.keys(group ? group.parallel : stage);
}

export function namesOf(stages: readonly StageSpec[]): Set<string> {
	return new Set(stages.flatMap(stageNames));
}

const STEP_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const RESERVED = new Set([
	"input",
	"parent",
	"parallel",
	"__proto__",
	"constructor",
	"prototype",
]);

/** The issues of a step name: reserved, malformed or already taken. */
export function nameIssues(
	name: string,
	taken: ReadonlySet<string>,
	pointer: string,
): SpecIssue[] {
	if (RESERVED.has(name))
		return [issue("reserved_name", pointer, `"${name}" is a reserved name`)];
	if (!STEP_NAME.test(name))
		return [
			issue(
				"invalid_name",
				pointer,
				`the step name "${name}" must match [A-Za-z_][A-Za-z0-9_-]*`,
			),
		];
	if (taken.has(name))
		return [
			issue(
				"duplicate_key",
				pointer,
				`the step name "${name}" is already used`,
			),
		];
	return [];
}

export function indexIssue(
	index: number,
	length: number,
	pointer: string,
): SpecIssue[] {
	return Number.isInteger(index) && index >= 0 && index < length
		? []
		: [
				issue(
					"invalid_shape",
					pointer,
					`stage ${index} does not exist (the pipe has ${length})`,
				),
			];
}
