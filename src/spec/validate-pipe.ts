/**
 * Validation of a pipe spec: its keys, mode, step names and stages (single or parallel).
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import type { SpecIssue } from "../domain/errors";
import type { Mode } from "../types";
import { SPEC_FORMAT } from "./format";
import { checkSchemaName } from "./validate-refs";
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
		if (
			root &&
			(key === "format" ||
				key === "version" ||
				key === "input" ||
				key === "output")
		)
			continue;
		if (key !== "name" && key !== "mode" && key !== "stages")
			w.issue(
				"invalid_shape",
				at(pointer, key),
				root
					? `unknown key "${key}" (a pipe spec has format, name, mode, version, input, output and stages)`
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
	if (root && spec.format !== undefined && spec.format !== SPEC_FORMAT)
		w.issue(
			"invalid_shape",
			at(pointer, "format"),
			`format must be "${SPEC_FORMAT}" (this version reads no other)`,
		);
	if (root)
		for (const key of ["input", "output"] as const)
			if (spec[key] !== undefined)
				checkSchemaName(w, spec[key], at(pointer, key), undefined, key);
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

/** The code of a needs issue. */
const INVALID_NEEDS: SpecIssue["code"] = "invalid_needs";

/**
 * The needs of a parallel stage: a record of branch name to an array of sibling names, none repeated, none the
 * branch itself, no cycle. Returns the direct dependencies that are valid, for the scope of paths.
 */
function checkNeeds(
	w: Walker,
	stage: Record<string, unknown>,
	pointer: string,
	names: ReadonlySet<string>,
	prefix: string,
): Map<string, string[]> {
	const deps = new Map<string, string[]>();
	if (stage.needs === undefined) return deps;
	const np = at(pointer, "needs");
	if (!isPlainObject(stage.needs)) {
		w.issue(
			INVALID_NEEDS,
			np,
			"needs must be an object of branch names to arrays of branch names",
		);
		return deps;
	}
	const issue = (where: string, message: string, name?: string) =>
		w.issue(
			INVALID_NEEDS,
			where,
			message,
			name === undefined ? undefined : `${prefix}${name}`,
		);
	for (const [name, list] of Object.entries(stage.needs)) {
		const kp = at(np, name);
		if (!names.has(name)) {
			issue(kp, `needs names "${name}", which is not a branch of the group`);
			continue;
		}
		if (!Array.isArray(list)) {
			issue(kp, `needs of "${name}" must be an array of branch names`, name);
			continue;
		}
		const valid: string[] = [];
		list.forEach((item: unknown, index) => {
			const ip = at(kp, index);
			if (typeof item !== "string")
				issue(ip, `needs of "${name}" must be an array of branch names`, name);
			else if (!names.has(item))
				issue(
					ip,
					`"${name}" needs "${item}", which is not a branch of the group`,
					name,
				);
			else if (item === name) issue(ip, `"${name}" cannot need itself`, name);
			else if (valid.includes(item))
				issue(ip, `"${name}" needs "${item}" more than once`, name);
			else valid.push(item);
		});
		deps.set(name, valid);
	}
	checkCycles(deps, np, issue);
	return deps;
}

/** Reports the edge that closes each cycle of needs (DFS over the valid dependencies). */
function checkCycles(
	deps: ReadonlyMap<string, readonly string[]>,
	np: string,
	issue: (where: string, message: string, name?: string) => void,
): void {
	const state = new Map<string, 1 | 2>();
	const stack: string[] = [];
	const visit = (name: string): void => {
		state.set(name, 1);
		stack.push(name);
		(deps.get(name) ?? []).forEach((parent, index) => {
			const seen = state.get(parent);
			if (seen === 1) {
				const loop = [...stack.slice(stack.indexOf(parent)), parent];
				issue(
					at(at(np, name), index),
					`needs forms a cycle: ${loop.join(" -> ")}`,
					name,
				);
			} else if (seen === undefined) visit(parent);
		});
		stack.pop();
		state.set(name, 2);
	};
	for (const name of deps.keys()) if (!state.has(name)) visit(name);
}

/** The branch names whose output a branch can read: its needs and, transitively, theirs. */
function ancestorsOf(
	name: string,
	deps: ReadonlyMap<string, readonly string[]>,
): Set<string> {
	const out = new Set<string>();
	const walk = (n: string) => {
		for (const p of deps.get(n) ?? [])
			if (!out.has(p)) {
				out.add(p);
				walk(p);
			}
	};
	walk(name);
	return out;
}

function checkParallel(
	w: Walker,
	stage: Record<string, unknown>,
	pointer: string,
	env: StageEnv,
): void {
	for (const key of Object.keys(stage)) {
		if (
			key !== "parallel" &&
			key !== "concurrency" &&
			key !== "settle" &&
			key !== "needs"
		)
			w.issue(
				"invalid_shape",
				at(pointer, key),
				`a parallel stage accepts only parallel, concurrency, settle and needs (found "${key}")`,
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
	const deps = checkNeeds(
		w,
		stage,
		pointer,
		new Set(Object.keys(branches)),
		env.prefix,
	);
	const before = new Set(env.avail);
	for (const [name, node] of Object.entries(branches)) {
		const bp = at(at(pointer, "parallel"), name);
		const scope = deps.has(name)
			? new Set([...before, ...ancestorsOf(name, deps)])
			: before;
		if (env.claim(name, bp))
			w.node(node, bp, `${env.prefix}${name}`, scope, env.mode);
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
