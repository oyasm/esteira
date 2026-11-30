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
export const KINDS = [
	"use",
	"pipe",
	"strategy",
	"when",
	"value",
	"opaque",
] as const;
export type Kind = (typeof KINDS)[number];
export const POLICY = ["retry", "timeout", "capture", "codec", "snapshot"];
export const ALLOWED: {
	readonly [K in Exclude<Kind, "opaque">]: readonly string[];
} = {
	use: ["use", "from", ...POLICY],
	pipe: ["pipe", "from", ...POLICY],
	strategy: ["strategy", "cases", "otherwise"],
	when: ["when", "run", "then", ...POLICY],
	value: ["value", "capture", "codec", "snapshot"],
};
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
	kind: Exclude<Kind, "opaque">,
	node: Record<string, unknown>,
): readonly string[] {
	return kind === "when" && whenTargetKey(node) === "then"
		? ["when", "then"]
		: ALLOWED[kind];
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
