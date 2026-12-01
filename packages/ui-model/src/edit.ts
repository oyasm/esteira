/**
 * What every block operation shares: the result of an edit, the stages of a spec and the rules of step names.
 * Layer: ui-model
 */
import type { PipeSpec, SpecIssue } from "@esteira/core/spec";
import { isParallelStage, isPipeSpec } from "./guards";
import {
	child,
	formatPointer,
	isRecord,
	parsePointer,
	updateAt,
} from "./pointer";
import type { EditResult, NodeSpec, ParallelStage, StageSpec } from "./types";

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

/** The stage as a parallel group; undefined for a single step (or no stage at all). */
export function parallelOf(
	stage: StageSpec | undefined,
): ParallelStage | undefined {
	return stage !== undefined && isParallelStage(stage) ? stage : undefined;
}

/** The stage as a single step: the name and its node; undefined for a parallel group. */
export function singleStep(
	stage: StageSpec | undefined,
): [string, NodeSpec] | undefined {
	const [entry] = Object.entries(stage ?? {});
	return stage !== undefined && !parallelOf(stage) && entry !== undefined
		? entry
		: undefined;
}

/** The record with one key renamed, the keys in the same order. */
export function renameKey(
	record: object,
	from: string,
	to: string,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [
			key === from ? to : key,
			value,
		]),
	);
}

function withKey(parent: unknown, key: string, next: unknown): unknown {
	if (Array.isArray(parent))
		return child(parent, key) === undefined
			? undefined
			: parent.with(Number(key), next);
	if (!isRecord(parent)) return undefined;
	const { [key]: _removed, ...others } = parent;
	return next === undefined ? others : { ...parent, [key]: next };
}

/**
 * A copy of the spec with next at pointer (undefined removes the key); the path is copied, the rest is
 * shared. The spec is given back unchanged when the pointer reaches nothing or the result is not a pipe.
 */
export function setAt(
	spec: PipeSpec,
	pointer: string,
	next: unknown,
): PipeSpec {
	const tokens = parsePointer(pointer);
	const key = tokens?.at(-1);
	if (tokens === undefined) return spec;
	if (key === undefined) return isPipeSpec(next) ? next : spec;
	const write = (parent: unknown) => withKey(parent, key, next);
	return updateAt(spec, tokens.slice(0, -1), write, isPipeSpec) ?? spec;
}

/** The needs of a group as a record of branch to the branches it waits for (empty when it has none). */
export function needsOf(
	group: ParallelStage,
): Readonly<Record<string, readonly string[]>> {
	return isRecord(group.needs) ? group.needs : {};
}

/** The group with these needs, keys in the order of the branches; empty lists and an empty record are dropped. */
export function withNeeds(
	group: ParallelStage,
	needs: Readonly<Record<string, readonly string[]>>,
): ParallelStage {
	const { needs: _old, ...rest } = group;
	const ordered = Object.keys(group.parallel).flatMap((name) => {
		const list = needs[name];
		return list !== undefined && list.length > 0 ? [[name, list] as const] : [];
	});
	return ordered.length === 0
		? rest
		: { ...rest, needs: Object.fromEntries(ordered) };
}

/** The branches whose output a branch can read through needs: its needs and, transitively, theirs. */
export function ancestorsOf(
	name: string,
	needs: Readonly<Record<string, readonly string[]>>,
): Set<string> {
	const out = new Set<string>();
	const walk = (current: string): void => {
		for (const parent of needs[current] ?? [])
			if (!out.has(parent)) {
				out.add(parent);
				walk(parent);
			}
	};
	walk(name);
	return out;
}

/** The step names a stage declares: its key, or the branches of a parallel group. */
export function stageNames(stage: StageSpec): string[] {
	const group = parallelOf(stage);
	return Object.keys(group ? group.parallel : stage);
}

export function namesOf(stages: readonly StageSpec[]): Set<string> {
	return new Set(stages.flatMap(stageNames));
}

const MAX_TRIES = 1000;

/** A step name not yet in the pipe (nor in taken): base, then base2, base3... */
export function freeStepName(
	spec: PipeSpec,
	base: string,
	taken: readonly string[] = [],
): string {
	const used = new Set([...namesOf(spec.stages), ...taken]);
	for (let index = 1; index < MAX_TRIES; index++) {
		const name = index === 1 ? base : `${base}${index}`;
		if (!used.has(name) && nameIssues(name, used, "").length === 0) return name;
	}
	return `${base}${MAX_TRIES}`;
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
