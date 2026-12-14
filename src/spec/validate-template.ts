/**
 * Validation of paths and templates: JSON values, $paths, { $literal } and { $expr }.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import { inspectSpecExpr } from "./expr-inspect";
import { parsePath } from "./paths";
import { at, type Sink } from "./validate-shared";

/** A path read by a strategy, a when or a template: well formed and rooted in a step already available. */
export function checkPath(
	c: Sink,
	value: unknown,
	pointer: string,
	path: string,
	avail: ReadonlySet<string>,
): void {
	if (typeof value !== "string" || !value.startsWith("$")) {
		c.issue(
			"invalid_path",
			pointer,
			"expected a path into the state, like $step.key",
			path,
		);
		return;
	}
	const parsed = parsePath(value);
	if (!parsed) {
		c.issue(
			"invalid_path",
			pointer,
			`"${value}" is not a valid path ($root.key.0; no __proto__, constructor, prototype)`,
			path,
		);
		return;
	}
	if (!avail.has(parsed.root)) {
		c.issue(
			"unknown_path",
			pointer,
			`"${value}" reads "${parsed.root}", which is not available here (available: ${[...avail].join(", ")})`,
			path,
		);
	}
}

/**
 * The condition of a when or the selector of a strategy: a path, or an expression object whose structure
 * and paths are checked like the rest of the spec.
 */
export function checkCondition(
	c: Sink,
	value: unknown,
	pointer: string,
	path: string,
	avail: ReadonlySet<string>,
): void {
	if (!isPlainObject(value)) {
		checkPath(c, value, pointer, path, avail);
		return;
	}
	const report = inspectSpecExpr(value);
	for (const problem of report.problems)
		c.issue("invalid_expr", pointer + problem.pointer, problem.message, path);
	for (const read of report.paths)
		checkPath(c, read.path, pointer + read.pointer, path, avail);
}

/** A template: JSON values, paths, { $literal } and { $expr }; no other key starts with $. */
export function checkTemplate(
	c: Sink,
	value: unknown,
	pointer: string,
	path: string,
	avail: ReadonlySet<string>,
): void {
	if (typeof value === "string") {
		if (value.startsWith("$")) checkPath(c, value, pointer, path, avail);
	} else if (Array.isArray(value))
		value.forEach((item, index) => {
			checkTemplate(c, item, at(pointer, index), path, avail);
		});
	else if (isPlainObject(value))
		checkTemplateObject(c, value, pointer, path, avail);
	else if (!isJsonScalar(value))
		c.issue("invalid_shape", pointer, "a template must be JSON", path);
}

const isJsonScalar = (value: unknown): boolean =>
	value === null ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value));

function checkTemplateObject(
	c: Sink,
	value: Record<string, unknown>,
	pointer: string,
	path: string,
	avail: ReadonlySet<string>,
): void {
	if (Object.hasOwn(value, "$literal")) {
		if (Object.keys(value).length !== 1)
			c.issue(
				"invalid_shape",
				pointer,
				"{ $literal } cannot have other keys",
				path,
			);
		return;
	}
	if (Object.hasOwn(value, "$expr")) {
		if (Object.keys(value).length !== 1)
			c.issue(
				"invalid_shape",
				pointer,
				"{ $expr } cannot have other keys",
				path,
			);
		else checkCondition(c, value.$expr, at(pointer, "$expr"), path, avail);
		return;
	}
	for (const [key, item] of Object.entries(value)) {
		if (key.startsWith("$"))
			c.issue(
				"invalid_shape",
				at(pointer, key),
				`template keys cannot start with $ ("${key}"); use { "$literal": ... } for literal values and { "$expr": ... } for an expression`,
				path,
			);
		else checkTemplate(c, item, at(pointer, key), path, avail);
	}
}
