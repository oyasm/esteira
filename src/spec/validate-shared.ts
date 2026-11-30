import { isPlainObject } from "../declare/nodes";
import type { SpecIssue } from "../types";
import { FORBIDDEN } from "./paths";

/** What a check needs: somewhere to report issues and the registry the spec is read against. */
export interface Sink {
	readonly registry: import("../types").Registry;
	issue(code: Code, pointer: string, message: string, path?: string): void;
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
	when: ["when", "then"],
	value: ["value", "capture", "codec", "snapshot"],
};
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
