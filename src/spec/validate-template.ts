/**
 * Validation of paths and templates: JSON values, $paths and { $literal }.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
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

/** A template: JSON values, paths and { $literal }; no key starts with $. */
export function checkTemplate(
	c: Sink,
	value: unknown,
	pointer: string,
	path: string,
	avail: ReadonlySet<string>,
): void {
	if (typeof value === "string") {
		if (value.startsWith("$")) checkPath(c, value, pointer, path, avail);
		return;
	}
	if (
		value === null ||
		typeof value === "boolean" ||
		(typeof value === "number" && Number.isFinite(value))
	)
		return;
	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			checkTemplate(c, item, at(pointer, index), path, avail);
		});
		return;
	}
	if (isPlainObject(value)) {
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
		for (const [key, item] of Object.entries(value)) {
			if (key.startsWith("$"))
				c.issue(
					"invalid_shape",
					at(pointer, key),
					`template keys cannot start with $ ("${key}"); use { "$literal": ... } for literal values`,
					path,
				);
			else checkTemplate(c, item, at(pointer, key), path, avail);
		}
		return;
	}
	c.issue("invalid_shape", pointer, "a template must be JSON", path);
}
