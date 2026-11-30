/**
 * What the spec checks share: the issue sink, the key tables, and the small helpers for pointers and counts.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import type { Mode, Registry, SpecIssue } from "../types";
import { FORBIDDEN } from "./paths";

/** What a check needs: somewhere to report issues and the registry the spec is read against. */
export interface Sink {
	readonly registry: Registry;
	issue(code: Code, pointer: string, message: string, path?: string): void;
}

/** A Sink that can also check the nested pipes and nodes of a spec (the two walk each other). */
export interface Walker extends Sink {
	pipe(
		spec: unknown,
		pointer: string,
		prefix: string,
		enclosing: Mode | undefined,
	): void;
	node(
		node: unknown,
		pointer: string,
		path: string,
		avail: ReadonlySet<string>,
		mode: Mode,
	): void;
}

export type Code = SpecIssue["code"];
/**
 * The keys that tell a spec node apart, one per shape, in the order the messages list them. The spec is
 * dispatched by these keys, not by NodeKind: a use, a value and a pipe all build a step or a mounted pipe.
 */
export const SPEC_SHAPES = [
	"use",
	"pipe",
	"strategy",
	"when",
	"value",
	"map",
	"wait",
] as const;
export type SpecShape = (typeof SPEC_SHAPES)[number];
/** The shape keys plus opaque, which toJSON writes and validation rejects. */
export const KINDS = [...SPEC_SHAPES, "opaque"] as const;
export type Kind = (typeof KINDS)[number];
/** The policy keys of a node: the one list validation and the build share. */
export const POLICY: readonly string[] = [
	"retry",
	"timeout",
	"capture",
	"codec",
	"snapshot",
	"undo",
];

/** What validation knows about each spec shape. */
export interface ShapeDef {
	/** The keys a node of this shape accepts. */
	readonly accepts: readonly string[];
	/** Whether it can be the run of a when that carries policy (the policy goes on it). */
	readonly takesWhenPolicy: boolean;
}

/** Exhaustive over SpecShape, so a new shape fails to compile until its keys are listed. */
export const SHAPE_DEFS: { readonly [S in SpecShape]: ShapeDef } = {
	use: { accepts: ["use", "from", ...POLICY], takesWhenPolicy: true },
	pipe: { accepts: ["pipe", "from", ...POLICY], takesWhenPolicy: true },
	strategy: {
		accepts: ["strategy", "cases", "otherwise"],
		takesWhenPolicy: false,
	},
	when: { accepts: ["when", "run", "then", ...POLICY], takesWhenPolicy: false },
	value: {
		accepts: ["value", "capture", "codec", "snapshot", "undo"],
		takesWhenPolicy: true,
	},
	map: {
		accepts: [
			"map",
			"run",
			"concurrency",
			"settle",
			"retry",
			"timeout",
			"capture",
		],
		takesWhenPolicy: false,
	},
	wait: { accepts: ["wait"], takesWhenPolicy: false },
};

/** "a, b or c": the keys of a message, joined with the last word given. */
export function listKeys(keys: readonly string[], last: "or" | "and"): string {
	return keys.length < 2
		? keys.join("")
		: `${keys.slice(0, -1).join(", ")} ${last} ${keys.at(-1)}`;
}
/** Which key holds the target of a when spec: run, the deprecated then, both (invalid) or none (invalid). */
export function whenTargetKey(
	node: Record<string, unknown>,
): "run" | "then" | "both" | undefined {
	const run = Object.hasOwn(node, "run");
	const then = Object.hasOwn(node, "then");
	if (run && then) return "both";
	return run ? "run" : then ? "then" : undefined;
}
/** The keys a node of this kind accepts; a when written with the deprecated then takes no policy. */
export function allowedKeys(
	kind: SpecShape,
	node: Record<string, unknown>,
): readonly string[] {
	return kind === "when" && whenTargetKey(node) === "then"
		? ["when", "then"]
		: SHAPE_DEFS[kind].accepts;
}
/** settle on a parallel stage or a map: only true. */
export function checkSettle(
	c: Sink,
	node: Record<string, unknown>,
	pointer: string,
	path?: string,
): void {
	if (node.settle !== undefined && node.settle !== true)
		c.issue(
			"invalid_policy",
			at(pointer, "settle"),
			"settle accepts only true",
			path,
		);
}
export const STEP_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
export const RESERVED = new Set(["input", "parent", "parallel", ...FORBIDDEN]);
export const CASE_FORBIDDEN = /[/:+()]/;

export const escapeKey = (key: string) =>
	key.replaceAll("~", "~0").replaceAll("/", "~1");
export const at = (pointer: string, key: string | number) =>
	`${pointer}/${escapeKey(String(key))}`;
export const isCount = (n: unknown, min: number): n is number =>
	typeof n === "number" && Number.isInteger(n) && n >= min;
export const own = (record: unknown, key: string): unknown =>
	isPlainObject(record) && Object.hasOwn(record, key) ? record[key] : undefined;
export const hasOwnKey = (record: unknown, key: string): boolean =>
	isPlainObject(record) && Object.hasOwn(record, key);
