/**
 * Parsing of the stages of a declared pipe: each stage is a record with one key (a step) or
 * { parallel, concurrency?, settle? }, validated and frozen into a StageDef. Layer: declare.
 */
import type { Mode } from "../types";
import { declarationError } from "./compile";
import { isPlainObject, type StageDef } from "./nodes";

interface Where {
	readonly pipe: string;
	readonly path: string;
}

function checkConcurrency(
	concurrency: unknown,
	mode: Mode,
	where: Where,
): void {
	if (concurrency === undefined) return;
	if (mode === "sync") {
		throw declarationError(
			"sync-concurrency",
			"a sync pipe runs branches in order: concurrency is not accepted",
			where,
		);
	}
	if (
		!(
			typeof concurrency === "number" &&
			Number.isInteger(concurrency) &&
			concurrency >= 1
		)
	) {
		throw declarationError(
			"invalid-option",
			"concurrency must be an integer >= 1",
			where,
		);
	}
}

const PARALLEL_KEYS: readonly string[] = ["parallel", "concurrency", "settle"];

function parallelStage(
	stage: Record<string, unknown>,
	mode: Mode,
	where: Where,
): StageDef {
	const extra = Object.keys(stage).filter(
		(key) => !PARALLEL_KEYS.includes(key),
	);
	if (extra.length > 0) {
		throw declarationError(
			"stage-keys",
			`a parallel stage accepts only parallel, concurrency and settle (found ${extra.join(", ")})`,
			where,
		);
	}
	const branches = stage.parallel;
	if (!isPlainObject(branches) || Object.keys(branches).length === 0) {
		throw declarationError(
			"stage-keys",
			"a parallel stage needs at least one branch",
			where,
		);
	}
	const { concurrency, settle } = stage;
	checkConcurrency(concurrency, mode, where);
	if (settle !== undefined && settle !== true)
		throw declarationError("invalid-option", "settle accepts only true", where);
	return Object.freeze({
		kind: "parallel",
		branches: Object.freeze(
			Object.entries(branches).map((entry) => Object.freeze(entry)),
		),
		...(typeof concurrency === "number" ? { concurrency } : {}),
		...(settle === true ? { settle } : {}),
	});
}

function stepStage(stage: Record<string, unknown>, where: Where): StageDef {
	const keys = Object.keys(stage);
	const [name] = keys;
	if (keys.length !== 1 || name === undefined) {
		throw declarationError(
			"stage-keys",
			keys.length === 0
				? "a stage needs exactly one key"
				: `a stage needs exactly one key (found ${keys.join(", ")}); use { parallel: {...} } for several`,
			where,
		);
	}
	return Object.freeze({ kind: "step", name, value: stage[name] });
}

/** @internal Validates one stage of a declaration (a one-key record, or a parallel group) and freezes its definition. */
export function stageOf(
	stage: unknown,
	pipe: string,
	index: number,
	mode: Mode,
): StageDef {
	const where = { pipe, path: `#${index + 1}` };
	if (!isPlainObject(stage)) {
		throw declarationError(
			"stage-keys",
			"a stage is a record with one key, or { parallel: {...} }",
			where,
		);
	}
	return Object.hasOwn(stage, "parallel")
		? parallelStage(stage, mode, where)
		: stepStage(stage, where);
}
