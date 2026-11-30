/**
 * Validation of a JSON spec against a registry: every issue, in spec order, without building anything.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import type { Mode, Registry, SpecIssue } from "../types";
import { checkNode } from "./validate-node";
import { checkPipe } from "./validate-pipe";
import type { Code, Walker } from "./validate-shared";

class Checker implements Walker {
	readonly issues: SpecIssue[] = [];
	constructor(readonly registry: Registry) {}

	issue(code: Code, pointer: string, message: string, path?: string): void {
		this.issues.push(
			path === undefined
				? { code, pointer, message }
				: { code, pointer, message, path },
		);
	}

	pipe(
		spec: unknown,
		pointer: string,
		prefix: string,
		enclosing: Mode | undefined,
	): void {
		checkPipe(this, spec, pointer, prefix, enclosing);
	}

	node(
		node: unknown,
		pointer: string,
		path: string,
		avail: ReadonlySet<string>,
		mode: Mode,
	): void {
		checkNode(this, node, pointer, path, avail, mode);
	}
}

/** Every issue of spec against registry, in spec order, without building anything. */
export function validateSpec(spec: unknown, registry: Registry): SpecIssue[] {
	const checker = new Checker(isPlainObject(registry) ? registry : {});
	if (registry !== undefined && !isPlainObject(registry))
		checker.issue(
			"invalid_registry",
			"/registry",
			"the registry must be an object",
		);
	checker.pipe(spec, "", "", undefined);
	return checker.issues;
}
