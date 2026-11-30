import { isPlainObject } from "../declare/nodes";
import type { Mode, Registry, SpecIssue } from "../types";
import { FORBIDDEN } from "./paths";
import { checkPolicy } from "./validate-policy";
import { checkPipeRef, checkUse } from "./validate-refs";
import {
	ALLOWED,
	at,
	CASE_FORBIDDEN,
	type Code,
	hasOwnKey,
	isCount,
	KINDS,
	type Kind,
	POLICY,
	RESERVED,
	STEP_NAME,
	whenTargetKey,
} from "./validate-shared";
import { checkPath, checkTemplate } from "./validate-template";

class Checker {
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
		if (!isPlainObject(spec)) {
			this.issue("invalid_shape", pointer, "a pipe spec must be an object");
			return;
		}
		for (const key of Object.keys(spec)) {
			if (key !== "name" && key !== "mode" && key !== "stages")
				this.issue(
					"invalid_shape",
					at(pointer, key),
					`unknown key "${key}" (a pipe spec has name, mode and stages)`,
				);
		}
		if (typeof spec.name !== "string" || spec.name === "")
			this.issue(
				"invalid_shape",
				at(pointer, "name"),
				"the pipe name must be a non-empty string",
			);
		let mode: Mode = enclosing ?? "async";
		if (spec.mode !== undefined) {
			if (spec.mode !== "async" && spec.mode !== "sync") {
				this.issue(
					"invalid_shape",
					at(pointer, "mode"),
					'mode must be "async" or "sync"',
				);
			} else {
				mode = spec.mode;
				if (enclosing === "sync" && mode === "async")
					this.issue(
						"mode_mismatch",
						at(pointer, "mode"),
						"an async pipe cannot be mounted in a sync pipe",
						prefix.slice(0, -1),
					);
			}
		}
		const stages = spec.stages;
		if (!Array.isArray(stages) || stages.length === 0) {
			this.issue(
				"invalid_shape",
				at(pointer, "stages"),
				"stages must be a non-empty array",
			);
			return;
		}
		const avail = new Set(["input", "parent"]);
		const seen = new Set<string>();
		const claim = (name: string, p: string): boolean => {
			const path = `${prefix}${name}`;
			if (RESERVED.has(name)) {
				this.issue("reserved_name", p, `"${name}" is a reserved name`, path);
				return false;
			}
			if (!STEP_NAME.test(name)) {
				this.issue(
					"invalid_name",
					p,
					`the step name "${name}" must match [A-Za-z_][A-Za-z0-9_-]*`,
					path,
				);
				return false;
			}
			if (seen.has(name)) {
				this.issue(
					"duplicate_key",
					p,
					`the step name "${name}" is already used`,
					path,
				);
				return false;
			}
			seen.add(name);
			return true;
		};
		stages.forEach((stage: unknown, index: number) => {
			const sp = at(at(pointer, "stages"), index);
			if (!isPlainObject(stage)) {
				this.issue(
					"invalid_shape",
					sp,
					"a stage is an object with one key, or { parallel, concurrency? }",
				);
				return;
			}
			if (Object.hasOwn(stage, "parallel")) {
				for (const key of Object.keys(stage)) {
					if (key !== "parallel" && key !== "concurrency")
						this.issue(
							"invalid_shape",
							at(sp, key),
							`a parallel stage accepts only parallel and concurrency (found "${key}")`,
						);
				}
				if (stage.concurrency !== undefined) {
					if (mode === "sync")
						this.issue(
							"invalid_policy",
							at(sp, "concurrency"),
							"a sync pipe runs branches in order: concurrency is not accepted",
						);
					else if (!isCount(stage.concurrency, 1))
						this.issue(
							"invalid_policy",
							at(sp, "concurrency"),
							"concurrency must be an integer > 0",
						);
				}
				const branches = stage.parallel;
				if (!isPlainObject(branches) || Object.keys(branches).length === 0) {
					this.issue(
						"invalid_shape",
						at(sp, "parallel"),
						"a parallel stage needs at least one branch",
					);
					return;
				}
				const before = new Set(avail);
				for (const [name, node] of Object.entries(branches)) {
					const bp = at(at(sp, "parallel"), name);
					if (claim(name, bp))
						this.node(node, bp, `${prefix}${name}`, before, mode);
					avail.add(name);
				}
				return;
			}
			const keys = Object.keys(stage);
			if (keys.length !== 1) {
				this.issue(
					"invalid_shape",
					sp,
					keys.length === 0
						? "a stage needs exactly one key"
						: `a stage needs exactly one key (found ${keys.join(", ")}); use { parallel: {...} } for several`,
				);
				return;
			}
			const name = keys[0] as string;
			const np = at(sp, name);
			if (claim(name, np))
				this.node(stage[name], np, `${prefix}${name}`, avail, mode);
			avail.add(name);
		});
	}

	node(
		node: unknown,
		pointer: string,
		path: string,
		avail: ReadonlySet<string>,
		mode: Mode,
	): void {
		if (!isPlainObject(node)) {
			this.issue("invalid_shape", pointer, "a node must be an object", path);
			return;
		}
		const kinds = KINDS.filter((kind) => Object.hasOwn(node, kind));
		if (kinds.includes("opaque")) {
			this.issue(
				"opaque_node",
				at(pointer, "opaque"),
				"an opaque node comes from toJSON() and cannot be loaded",
				path,
			);
			return;
		}
		if (kinds.length !== 1) {
			this.issue(
				"invalid_shape",
				pointer,
				kinds.length === 0
					? "a node needs one of the keys use, pipe, strategy, when or value"
					: `a node has only one of the keys use, pipe, strategy, when and value (found ${kinds.join(", ")})`,
				path,
			);
			return;
		}
		const kind = kinds[0] as Exclude<Kind, "opaque">;
		const allowed = ALLOWED[kind];
		for (const key of Object.keys(node)) {
			if (allowed.includes(key)) continue;
			if (POLICY.includes(key))
				this.issue(
					"invalid_policy",
					at(pointer, key),
					`${key} is not accepted on a ${kind} node`,
					path,
				);
			else
				this.issue(
					"invalid_shape",
					at(pointer, key),
					`unknown key "${key}" (a ${kind} node accepts ${allowed.join(", ")})`,
					path,
				);
		}
		switch (kind) {
			case "use":
				checkUse(this, node, pointer, path);
				if (Object.hasOwn(node, "from"))
					checkTemplate(this, node.from, at(pointer, "from"), path, avail);
				break;
			case "pipe": {
				const ref = node.pipe;
				if (typeof ref === "string") {
					checkPipeRef(this, ref, at(pointer, "pipe"), path, mode);
				} else if (isPlainObject(ref)) {
					this.pipe(ref, at(pointer, "pipe"), `${path}/`, mode);
				} else {
					this.issue(
						"invalid_shape",
						at(pointer, "pipe"),
						"pipe must be the name of a registered pipe or an inline pipe spec",
						path,
					);
				}
				if (Object.hasOwn(node, "from"))
					checkTemplate(this, node.from, at(pointer, "from"), path, avail);
				break;
			}
			case "strategy": {
				checkPath(this, node.strategy, at(pointer, "strategy"), path, avail);
				const cases = node.cases;
				if (!isPlainObject(cases) || Object.keys(cases).length === 0) {
					this.issue(
						"invalid_shape",
						at(pointer, "cases"),
						"a strategy needs at least one case",
						path,
					);
				} else {
					for (const [name, value] of Object.entries(cases)) {
						const cp = at(at(pointer, "cases"), name);
						const casePath = `${path}:${name}`;
						if (
							name === "" ||
							CASE_FORBIDDEN.test(name) ||
							name.startsWith("$") ||
							name.startsWith("~") ||
							FORBIDDEN.has(name)
						) {
							this.issue(
								"invalid_name",
								cp,
								`the case name "${name}" cannot be empty, contain / : + ( ) nor start with $ or ~`,
								casePath,
							);
							continue;
						}
						this.node(value, cp, casePath, avail, mode);
					}
				}
				if (Object.hasOwn(node, "otherwise")) {
					if (hasOwnKey(cases, "otherwise"))
						this.issue(
							"invalid_shape",
							at(pointer, "otherwise"),
							'a case named "otherwise" cannot be used with otherwise',
							path,
						);
					this.node(
						node.otherwise,
						at(pointer, "otherwise"),
						`${path}:otherwise`,
						avail,
						mode,
					);
				}
				break;
			}
			case "when": {
				checkPath(this, node.when, at(pointer, "when"), path, avail);
				const target = whenTargetKey(node);
				if (target === "both")
					this.issue(
						"invalid_shape",
						pointer,
						"a when has run or then, not both (then is deprecated: use run)",
						path,
					);
				else if (target === undefined)
					this.issue("invalid_shape", pointer, "when needs run", path);
				else this.node(node[target], at(pointer, target), path, avail, mode);
				break;
			}
			case "value":
				checkTemplate(this, node.value, at(pointer, "value"), path, avail);
				break;
		}
		checkPolicy(this, node, pointer, path, mode);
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
