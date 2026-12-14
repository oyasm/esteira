/**
 * Validation of the names a node refers to in the registry (functions and pipes).
 * Layer: spec
 */

import { isPipe } from "../declare/pipe";
import { isStandardSchema } from "../domain/schema";
import type { Mode } from "../types";
import { at, hasOwnKey, own, type Sink } from "./validate-shared";

/** The name of a registered function in a use node. */
export function checkUse(
	c: Sink,
	node: Record<string, unknown>,
	pointer: string,
	path: string,
): void {
	checkFunctionName(c, node.use, at(pointer, "use"), path, "use");
}

/** A name that must be a function of registry.functions (use, the validate of a wait); pointer is the name's. */
export function checkFunctionName(
	c: Sink,
	name: unknown,
	pointer: string,
	path: string,
	what: string,
): void {
	const registry = c.registry;
	if (typeof name !== "string") {
		c.issue(
			"invalid_shape",
			pointer,
			`${what} must be the name of a registered function`,
			path,
		);
	} else if (!hasOwnKey(registry.functions, name)) {
		c.issue(
			"unknown_function",
			pointer,
			`no function "${name}" in registry.functions`,
			path,
		);
	} else if (typeof own(registry.functions, name) !== "function") {
		c.issue(
			"invalid_registry",
			at("/registry/functions", name),
			`registry.functions["${name}"] is not a function`,
			path,
		);
	}
}

/** A name in registry.schemas: it must exist and be a Standard Schema. */
export function checkSchemaName(
	c: Sink,
	name: unknown,
	pointer: string,
	path: string | undefined,
	what: string,
): void {
	if (typeof name !== "string")
		c.issue(
			"invalid_shape",
			pointer,
			`${what} must be the name of a schema in registry.schemas`,
			path,
		);
	else if (!hasOwnKey(c.registry.schemas, name))
		c.issue(
			"unknown_schema",
			pointer,
			`no schema "${name}" in registry.schemas`,
			path,
		);
	else if (!isStandardSchema(own(c.registry.schemas, name)))
		c.issue(
			"invalid_registry",
			at("/registry/schemas", name),
			`registry.schemas["${name}"] is not a Standard Schema`,
			path,
		);
}

/** A pipe node that names a registered pipe: it must exist, be a pipe and fit the mode. */
export function checkPipeRef(
	c: Sink,
	ref: string,
	pointer: string,
	path: string,
	mode: Mode,
): void {
	const registry = c.registry;
	const found = own(registry.pipes, ref);
	if (!hasOwnKey(registry.pipes, ref))
		c.issue(
			"unknown_pipe",
			pointer,
			`no pipe "${ref}" in registry.pipes`,
			path,
		);
	else if (!isPipe(found))
		c.issue(
			"invalid_registry",
			at("/registry/pipes", ref),
			`registry.pipes["${ref}"] is not a pipe`,
			path,
		);
	else if (mode === "sync" && found.mode === "async")
		c.issue(
			"mode_mismatch",
			pointer,
			`the async pipe "${ref}" cannot be mounted in a sync pipe`,
			path,
		);
}
