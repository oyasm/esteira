/**
 * Validation of a pipe spec: its keys, mode, step names and stages (single or parallel).
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import type { Mode } from "../types";
import {
	at,
	checkSettle,
	isCount,
	RESERVED,
	STEP_NAME,
	type Walker,
} from "./validate-shared";

/** What a stage needs from the pipe around it. */
interface StageEnv {
	readonly prefix: string;
	readonly mode: Mode;
	/** The steps whose output a node can read, growing as stages are checked. */
	readonly avail: Set<string>;
	claim(name: string, pointer: string): boolean;
}

/** The keys of a pipe spec: the root may also carry a manual version. */
function checkPipeKeys(
	w: Walker,
	spec: Record<string, unknown>,
	pointer: string,
	prefix: string,
): void {
	const root = prefix === "";
	for (const key of Object.keys(spec)) {
		if (key === "version" && root) continue;
		if (key !== "name" && key !== "mode" && key !== "stages")
			w.issue(
				"invalid_shape",
				at(pointer, key),
				root
					? `unknown key "${key}" (a pipe spec has name, mode, version and stages)`
					: `unknown key "${key}" (a pipe spec has name, mode and stages)`,
			);
	}
	if (root && spec.version !== undefined)
		if (typeof spec.version !== "string" || spec.version === "")
			w.issue(
				"invalid_shape",
				at(pointer, "version"),
				"the version must be a non-empty string",
			);
	if (typeof spec.name !== "string" || spec.name === "")
		w.issue(
			"invalid_shape",
			at(pointer, "name"),
			"the pipe name must be a non-empty string",
		);
}

/** The mode of the pipe: its own when valid, else the enclosing one, else async. */
function checkMode(
	w: Walker,
	spec: Record<string, unknown>,
	pointer: string,
	prefix: string,
	enclosing: Mode | undefined,
): Mode {
	const fallback: Mode = enclosing ?? "async";
	if (spec.mode === undefined) return fallback;
	if (spec.mode !== "async" && spec.mode !== "sync") {
		w.issue(
			"invalid_shape",
			at(pointer, "mode"),
			'mode must be "async" or "sync"',
		);
		return fallback;
	}
	if (enclosing === "sync" && spec.mode === "async")
		w.issue(
			"mode_mismatch",
			at(pointer, "mode"),
			"an async pipe cannot be mounted in a sync pipe",
			prefix.slice(0, -1),
		);
	return spec.mode;
}

/** Claims step names: reserved, malformed and repeated names are reported once and refused. */
function makeClaim(w: Walker, prefix: string): StageEnv["claim"] {
	const seen = new Set<string>();
	return (name, pointer) => {
		const path = `${prefix}${name}`;
		if (RESERVED.has(name)) {
			w.issue("reserved_name", pointer, `"${name}" is a reserved name`, path);
			return false;
		}
		if (!STEP_NAME.test(name)) {
			w.issue(
				"invalid_name",
				pointer,
				`the step name "${name}" must match [A-Za-z_][A-Za-z0-9_-]*`,
				path,
			);
			return false;
		}
		if (seen.has(name)) {
			w.issue(
				"duplicate_key",
				pointer,
				`the step name "${name}" is already used`,
				path,
			);
			return false;
		}
		seen.add(name);
		return true;
	};
}

function checkConcurrency(
	w: Walker,
	stage: Record<string, unknown>,
	pointer: string,
	mode: Mode,
): void {
	if (stage.concurrency === undefined) return;
	const where = at(pointer, "concurrency");
	if (mode === "sync")
		w.issue(
			"invalid_policy",
			where,
			"a sync pipe runs branches in order: concurrency is not accepted",
		);
	else if (!isCount(stage.concurrency, 1))
		w.issue("invalid_policy", where, "concurrency must be an integer > 0");
}

function checkParallel(
	w: Walker,
	stage: Record<string, unknown>,
	pointer: string,
	env: StageEnv,
): void {
	for (const key of Object.keys(stage)) {
		if (key !== "parallel" && key !== "concurrency" && key !== "settle")
			w.issue(
				"invalid_shape",
				at(pointer, key),
				`a parallel stage accepts only parallel, concurrency and settle (found "${key}")`,
			);
	}
	checkConcurrency(w, stage, pointer, env.mode);
	checkSettle(w, stage, pointer);
	const branches = stage.parallel;
	if (!isPlainObject(branches) || Object.keys(branches).length === 0) {
		w.issue(
			"invalid_shape",
			at(pointer, "parallel"),
			"a parallel stage needs at least one branch",
		);
		return;
	}
	const before = new Set(env.avail);
	for (const [name, node] of Object.entries(branches)) {
		const bp = at(at(pointer, "parallel"), name);
		if (env.claim(name, bp))
			w.node(node, bp, `${env.prefix}${name}`, before, env.mode);
		env.avail.add(name);
	}
}

function checkSingle(
	w: Walker,
	stage: Record<string, unknown>,
	pointer: string,
	env: StageEnv,
): void {
	const keys = Object.keys(stage);
	const [name] = keys;
	if (keys.length !== 1 || name === undefined) {
		w.issue(
			"invalid_shape",
			pointer,
			keys.length === 0
				? "a stage needs exactly one key"
				: `a stage needs exactly one key (found ${keys.join(", ")}); use { parallel: {...} } for several`,
		);
		return;
	}
	const np = at(pointer, name);
	if (env.claim(name, np))
		w.node(stage[name], np, `${env.prefix}${name}`, env.avail, env.mode);
	env.avail.add(name);
}

function checkStage(
	w: Walker,
	stage: unknown,
	pointer: string,
	env: StageEnv,
): void {
	if (!isPlainObject(stage)) {
		w.issue(
			"invalid_shape",
			pointer,
			"a stage is an object with one key, or { parallel, concurrency? }",
		);
		return;
	}
	if (Object.hasOwn(stage, "parallel")) checkParallel(w, stage, pointer, env);
	else checkSingle(w, stage, pointer, env);
}

/** A pipe spec (the root or an inline pipe): header, then every stage in order. */
export function checkPipe(
	w: Walker,
	spec: unknown,
	pointer: string,
	prefix: string,
	enclosing: Mode | undefined,
): void {
	if (!isPlainObject(spec)) {
		w.issue("invalid_shape", pointer, "a pipe spec must be an object");
		return;
	}
	checkPipeKeys(w, spec, pointer, prefix);
	const mode = checkMode(w, spec, pointer, prefix, enclosing);
	const stages = spec.stages;
	if (!Array.isArray(stages) || stages.length === 0) {
		w.issue(
			"invalid_shape",
			at(pointer, "stages"),
			"stages must be a non-empty array",
		);
		return;
	}
	const env: StageEnv = {
		prefix,
		mode,
		avail: new Set(["input", "parent"]),
		claim: makeClaim(w, prefix),
	};
	stages.forEach((stage: unknown, index: number) => {
		checkStage(w, stage, at(at(pointer, "stages"), index), env);
	});
}
