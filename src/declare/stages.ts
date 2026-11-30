/**
 * Parsing of the stages of a declared pipe: each stage is a record with one key (a step) or
 * { parallel, concurrency?, settle? }, validated and frozen into a StageDef. The values of the steps are
 * copied as they are when declared (plain objects and arrays all the way down), so a literal mutated afterwards
 * changes neither the pipe nor what is built from its definition: .pipe(...) and mounts compile it again.
 * Layer: declare.
 */
import type { Mode } from "../types";
import { declarationError } from "./compile";
import { isPlainObject, refOf, type StageDef, setRef } from "./nodes";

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

/**
 * A frozen copy of a node value as declared: plain objects and arrays are copied all the way down, keeping the
 * registry name setRef gave them; functions, pipes and other objects (codecs of a class, schemas) are kept.
 */
function declared(value: unknown, seen: Map<object, unknown>): unknown {
	if (typeof value !== "object" || value === null) return value;
	const done = seen.get(value);
	if (done !== undefined) return done;
	if (Array.isArray(value)) {
		const copy: unknown[] = [];
		seen.set(value, copy);
		for (const item of value) copy.push(declared(item, seen));
		return Object.freeze(copy);
	}
	if (!isPlainObject(value)) return value;
	const copy: Record<string, unknown> = {};
	seen.set(value, copy);
	for (const [key, item] of Object.entries(value))
		copy[key] = declared(item, seen);
	const ref = refOf(value);
	return ref === undefined ? Object.freeze(copy) : setRef(copy, ref);
}

const nodeAsDeclared = (value: unknown): unknown => declared(value, new Map());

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
			Object.entries(branches).map(([name, value]) =>
				Object.freeze([name, nodeAsDeclared(value)] as const),
			),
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
	return Object.freeze({
		kind: "step",
		name,
		value: nodeAsDeclared(stage[name]),
	});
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
