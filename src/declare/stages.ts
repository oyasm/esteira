/**
 * Parsing of the stages of a declared pipe: each stage is a record with one key (a step) or
 * { parallel, concurrency?, settle?, needs? }, validated and frozen into a StageDef. The values of the steps are
 * copied as they are when declared (plain objects and arrays all the way down), so a literal mutated afterwards
 * changes neither the pipe nor what is built from its definition: .pipe(...) and mounts compile it again.
 * Layer: declare.
 */
import { isStandardSchema } from "../domain/schema";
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
	// A Standard Schema is kept as it is, even a plain object: toJSON finds its name by identity.
	if (!isPlainObject(value) || isStandardSchema(value)) return value;
	const copy: Record<string, unknown> = {};
	seen.set(value, copy);
	for (const [key, item] of Object.entries(value))
		copy[key] = declared(item, seen);
	const ref = refOf(value);
	return ref === undefined ? Object.freeze(copy) : setRef(copy, ref);
}

const nodeAsDeclared = (value: unknown): unknown => declared(value, new Map());

const PARALLEL_KEYS: readonly string[] = [
	"parallel",
	"concurrency",
	"settle",
	"needs",
];

type Needs = Readonly<Record<string, readonly string[]>>;

/**
 * The needs of a group, checked and frozen: a record of arrays of names, each a sibling of the key, none
 * repeated, none the key itself, and no cycle. Branches with an empty list are left out, and so is needs when
 * no branch needs anything, so such a group compiles as one without needs. Keys, and the names in each list,
 * follow the order of the branches, so the same needs written in another order describe and hash the same.
 * JSON goes through here too (it is never typed), so every check runs at runtime. Throws EsteiraError
 * "declaration" with code "invalid-needs" at the path of the group.
 */
function needsOf(
	needs: unknown,
	names: readonly string[],
	where: Where,
): Needs | undefined {
	if (needs === undefined) return undefined;
	const invalid = (message: string) =>
		declarationError("invalid-needs", message, {
			pipe: where.pipe,
			path: `(${names.join("+")})`,
		});
	if (!isPlainObject(needs))
		throw invalid("needs must be a record of branch names to arrays of names");
	for (const key of Object.keys(needs))
		if (!names.includes(key))
			throw invalid(`needs names "${key}", which is not a branch of the group`);
	const out: Record<string, readonly string[]> = {};
	for (const name of names) {
		if (!Object.hasOwn(needs, name)) continue;
		const list = needs[name];
		if (!Array.isArray(list))
			throw invalid(`needs of "${name}" must be an array of branch names`);
		const seen = new Set<string>();
		for (const item of list) {
			if (typeof item !== "string")
				throw invalid(`needs of "${name}" must be an array of branch names`);
			if (item === name) throw invalid(`"${name}" cannot need itself`);
			if (!names.includes(item))
				throw invalid(
					`"${name}" needs "${item}", which is not a branch of the group`,
				);
			if (seen.has(item))
				throw invalid(`"${name}" needs "${item}" more than once`);
			seen.add(item);
		}
		if (list.length > 0)
			out[name] = Object.freeze(names.filter((item) => seen.has(item)));
	}
	const cycle = cycleOf(out, names);
	if (cycle) throw invalid(`needs forms a cycle: ${cycle.join(" -> ")}`);
	return Object.keys(out).length > 0 ? Object.freeze(out) : undefined;
}

/** A cycle of needs as the names along it (first name repeated at the end), or undefined (DFS). */
function cycleOf(needs: Needs, names: readonly string[]): string[] | undefined {
	const state = new Map<string, "open" | "done">();
	const trail: string[] = [];
	const visit = (name: string): string[] | undefined => {
		const at = state.get(name);
		if (at === "done") return undefined;
		if (at === "open") return [...trail.slice(trail.indexOf(name)), name];
		state.set(name, "open");
		trail.push(name);
		for (const parent of needs[name] ?? []) {
			const found = visit(parent);
			if (found) return found;
		}
		trail.pop();
		state.set(name, "done");
		return undefined;
	};
	for (const name of names) {
		const found = visit(name);
		if (found) return found;
	}
	return undefined;
}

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
			`a parallel stage accepts only parallel, concurrency, settle and needs (found ${extra.join(", ")})`,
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
	const needs = needsOf(stage.needs, Object.keys(branches), where);
	return Object.freeze({
		kind: "parallel",
		branches: Object.freeze(
			Object.entries(branches).map(([name, value]) =>
				Object.freeze([name, nodeAsDeclared(value)] as const),
			),
		),
		...(typeof concurrency === "number" ? { concurrency } : {}),
		...(settle === true ? { settle } : {}),
		...(needs ? { needs } : {}),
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
