import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { codec } from "../declare/nodes";
import type { Registry } from "../types";
import { invalidSpec } from "./errors";
import { validateSpec } from "./index";

const stub = (fn: unknown) => fn as never;
const registry = (): Registry => ({
	functions: { f: () => 1, g: (_v: unknown, _c: unknown) => 2 },
	pipes: {
		sub: pipe("sub")({ a: () => 1 }),
		subAsync: pipe("subAsync")({ a: () => 1 }),
	},
	codecs: {
		c: codec(
			(x: number) => x,
			(x: number) => x,
		),
	},
	retryWhen: { r: () => true },
});

const codes = (spec: unknown, reg: unknown = registry()) =>
	validateSpec(spec, reg as Registry).map((i) => i.code);
const wrap = (node: unknown, extra: Record<string, unknown> = {}) => ({
	name: "p",
	...extra,
	stages: [{ s: node }],
});

describe("validateSpec: pipe shape", () => {
	test("a pipe spec must be an object", () => {
		expect(codes(null)).toEqual(["invalid_shape"]);
		expect(codes([])).toEqual(["invalid_shape"]);
	});
	test("unknown keys, missing name, bad mode, empty stages", () => {
		expect(
			codes({ name: "p", extra: 1, stages: [{ s: { value: 1 } }] }),
		).toEqual(["invalid_shape"]);
		expect(codes({ stages: [{ s: { value: 1 } }] })).toEqual(["invalid_shape"]);
		expect(codes(wrap({ value: 1 }, { mode: "fast" }))).toEqual([
			"invalid_shape",
		]);
		expect(codes({ name: "p", stages: [] })).toEqual(["invalid_shape"]);
		expect(codes({ name: "p" })).toEqual(["invalid_shape"]);
	});
	test("an inline async pipe in a sync pipe is a mode mismatch", () => {
		const spec = wrap(
			{ pipe: { name: "in", mode: "async", stages: [{ a: { value: 1 } }] } },
			{ mode: "sync" },
		);
		expect(codes(spec)).toEqual(["mode_mismatch"]);
	});
	test("a mounted async pipe in a sync pipe is a mode mismatch", () => {
		const reg = registry();
		(reg.pipes as Record<string, unknown>).asyncOne = pipe("asyncOne")({
			a: () => Promise.resolve(1),
		});
		expect(codes(wrap({ pipe: "asyncOne" }, { mode: "sync" }), reg)).toEqual([
			"mode_mismatch",
		]);
	});
});

describe("validateSpec: stages", () => {
	test("a stage must be an object with one key", () => {
		expect(codes({ name: "p", stages: [1] })).toEqual(["invalid_shape"]);
		expect(codes({ name: "p", stages: [{}] })).toEqual(["invalid_shape"]);
		expect(
			codes({ name: "p", stages: [{ a: { value: 1 }, b: { value: 2 } }] }),
		).toEqual(["invalid_shape"]);
	});
	test("reserved, invalid and duplicate names", () => {
		expect(codes({ name: "p", stages: [{ input: { value: 1 } }] })).toEqual([
			"reserved_name",
		]);
		expect(codes({ name: "p", stages: [{ "a b": { value: 1 } }] })).toEqual([
			"invalid_name",
		]);
		expect(
			codes({ name: "p", stages: [{ a: { value: 1 } }, { a: { value: 2 } }] }),
		).toEqual(["duplicate_key"]);
	});
	test("parallel stages: extra keys, concurrency and branches", () => {
		const par = (stage: Record<string, unknown>, extra = {}) => ({
			name: "p",
			...extra,
			stages: [stage],
		});
		expect(codes(par({ parallel: { a: { value: 1 } }, other: 1 }))).toEqual([
			"invalid_shape",
		]);
		expect(
			codes(
				par(
					{ parallel: { a: { value: 1 } }, concurrency: 2 },
					{ mode: "sync" },
				),
			),
		).toEqual(["invalid_policy"]);
		expect(
			codes(par({ parallel: { a: { value: 1 } }, concurrency: 0 })),
		).toEqual(["invalid_policy"]);
		expect(codes(par({ parallel: {} }))).toEqual(["invalid_shape"]);
		expect(codes(par({ parallel: 3 }))).toEqual(["invalid_shape"]);
	});
});

describe("validateSpec: nodes", () => {
	test("a node must be an object with exactly one kind", () => {
		expect(codes(wrap(5))).toEqual(["invalid_shape"]);
		expect(codes(wrap({}))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ use: "f", value: 1 }))).toEqual(["invalid_shape"]);
		expect(
			codes(wrap({ opaque: "step", path: "s", reason: "function" })),
		).toEqual(["opaque_node"]);
	});
	test("keys not accepted by the kind", () => {
		expect(
			codes(
				wrap({
					strategy: "$input",
					cases: { a: { value: 1 } },
					retry: { times: 1 },
				}),
			),
		).toContain("invalid_policy");
		expect(codes(wrap({ value: 1, nope: 1 }))).toEqual(["invalid_shape"]);
	});
	test("use: not a string, unknown, not a function", () => {
		expect(codes(wrap({ use: 3 }))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ use: "zzz" }))).toEqual(["unknown_function"]);
		const reg = registry();
		(reg.functions as Record<string, unknown>).bad = 5;
		expect(codes(wrap({ use: "bad" }), reg)).toEqual(["invalid_registry"]);
	});
	test("pipe: unknown, not a pipe, wrong shape", () => {
		expect(codes(wrap({ pipe: "zzz" }))).toEqual(["unknown_pipe"]);
		const reg = registry();
		(reg.pipes as Record<string, unknown>).bad = {};
		expect(codes(wrap({ pipe: "bad" }), reg)).toEqual(["invalid_registry"]);
		expect(codes(wrap({ pipe: 4 }))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ pipe: "sub", from: "$input" }))).toEqual([]);
	});
	test("strategy: bad cases, forbidden names, otherwise clash", () => {
		expect(codes(wrap({ strategy: "$input", cases: {} }))).toEqual([
			"invalid_shape",
		]);
		expect(
			codes(wrap({ strategy: "$input", cases: { "a/b": { value: 1 } } })),
		).toEqual(["invalid_name"]);
		expect(
			codes(
				wrap({
					strategy: "$input",
					cases: { otherwise: { value: 1 } },
					otherwise: { value: 2 },
				}),
			),
		).toEqual(["invalid_shape"]);
		expect(
			codes(
				wrap({
					strategy: "$input",
					cases: { a: { value: 1 } },
					otherwise: { value: 2 },
				}),
			),
		).toEqual([]);
	});
	test("when: path and run", () => {
		expect(codes(wrap({ when: "$input" }))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ when: "input", run: { value: 1 } }))).toEqual([
			"invalid_path",
		]);
		expect(codes(wrap({ when: "$input", run: { value: 1 } }))).toEqual([]);
	});
});

describe("validateSpec: paths and templates", () => {
	test("invalid, malformed and unavailable paths", () => {
		expect(codes(wrap({ when: 3, run: { value: 1 } }))).toEqual([
			"invalid_path",
		]);
		expect(codes(wrap({ when: "$a..b", run: { value: 1 } }))).toEqual([
			"invalid_path",
		]);
		expect(codes(wrap({ when: "$zzz", run: { value: 1 } }))).toEqual([
			"unknown_path",
		]);
	});
	test("templates: literals, arrays, objects, non-JSON", () => {
		expect(codes(wrap({ value: [1, "$input", null, true, "x"] }))).toEqual([]);
		expect(codes(wrap({ value: { $literal: 1, other: 2 } }))).toEqual([
			"invalid_shape",
		]);
		expect(codes(wrap({ value: { $literal: { $x: 1 } } }))).toEqual([]);
		expect(codes(wrap({ value: { $bad: 1 } }))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ value: { ok: "$input", n: [1] } }))).toEqual([]);
		expect(codes(wrap({ value: Number.NaN }))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ value: stub(() => 1) }))).toEqual(["invalid_shape"]);
		expect(codes(wrap({ value: undefined }))).toEqual(["invalid_shape"]);
	});
});

describe("validateSpec: policy", () => {
	const use = (extra: Record<string, unknown>) => wrap({ use: "f", ...extra });
	test("retry shapes", () => {
		expect(codes(use({ retry: 3 }))).toEqual(["invalid_policy"]);
		expect(codes(use({ retry: { times: 1, nope: 1 } }))).toEqual([
			"invalid_policy",
		]);
		expect(codes(use({ retry: { times: -1 } }))).toEqual(["invalid_policy"]);
		expect(codes(use({ retry: { times: 1, delay: 0 } }))).toEqual([
			"invalid_policy",
		]);
		expect(codes(use({ retry: { times: 1, delay: 5 } }))).toEqual([]);
		expect(codes(use({ retry: { times: 1, delay: 5 } }), registry())).toEqual(
			[],
		);
		expect(
			codes(
				wrap({ use: "f", retry: { times: 1, delay: 5 } }, { mode: "sync" }),
			),
		).toEqual(["invalid_policy"]);
	});
	test("retry.when", () => {
		expect(codes(use({ retry: { times: 1, when: 3 } }))).toEqual([
			"invalid_policy",
		]);
		expect(codes(use({ retry: { times: 1, when: "zzz" } }))).toEqual([
			"unknown_retry_when",
		]);
		const reg = registry();
		(reg.retryWhen as Record<string, unknown>).bad = 1;
		expect(codes(use({ retry: { times: 1, when: "bad" } }), reg)).toEqual([
			"invalid_registry",
		]);
		expect(codes(use({ retry: { times: 1, when: "r" } }))).toEqual([]);
	});
	test("timeout, capture, snapshot", () => {
		expect(codes(use({ timeout: 0 }))).toEqual(["invalid_policy"]);
		expect(codes(use({ timeout: 10 }))).toEqual([]);
		expect(codes(wrap({ use: "f", timeout: 10 }, { mode: "sync" }))).toEqual([
			"invalid_policy",
		]);
		expect(codes(use({ capture: true }))).toEqual(["invalid_policy"]);
		expect(codes(use({ snapshot: true }))).toEqual(["invalid_policy"]);
		expect(codes(use({ capture: false, snapshot: false }))).toEqual([]);
	});
	test("codec", () => {
		expect(codes(use({ codec: 3 }))).toEqual(["invalid_policy"]);
		expect(codes(use({ codec: "zzz" }))).toEqual(["unknown_codec"]);
		const reg = registry();
		(reg.codecs as Record<string, unknown>).bad = { encode: () => 1 };
		(reg.codecs as Record<string, unknown>).nul = null;
		expect(codes(use({ codec: "bad" }), reg)).toEqual(["invalid_registry"]);
		expect(codes(use({ codec: "nul" }), reg)).toEqual(["invalid_registry"]);
		expect(codes(use({ codec: "c" }))).toEqual([]);
	});
});

describe("validateSpec: registry", () => {
	test("the registry must be an object; undefined is empty", () => {
		expect(codes(wrap({ value: 1 }), 5)).toEqual(["invalid_registry"]);
		expect(codes(wrap({ value: 1 }), undefined)).toEqual([]);
	});
	test("invalidSpec without issues and with a pointer-less issue", () => {
		expect(invalidSpec([]).message).toContain("no issue");
		const e = invalidSpec(
			[{ code: "invalid_shape", pointer: "", message: "m", path: "a" }],
			"x",
		);
		expect(e.message).toContain("at / (a)");
		expect(
			invalidSpec([{ code: "invalid_shape", pointer: "/a", message: "m" }])
				.message,
		).not.toContain("(and");
	});
});

describe("when with a policy on the when itself", () => {
	const reg = (): Registry => ({
		functions: { f: () => 1 },
		retryWhen: { r: () => true },
	});
	const when = (
		extra: Record<string, unknown>,
		run: unknown = { use: "f" },
	) => ({
		name: "w",
		stages: [{ s: { when: "$input", run, ...extra } }],
	});
	const issues = (spec: unknown) => validateSpec(spec, reg());

	test("accepts { when, run, retry, timeout } like TypeScript", () => {
		expect(
			issues(when({ retry: { times: 2, when: "r" }, timeout: 50 })),
		).toEqual([]);
	});
	test("accepts the policy inside run as well", () => {
		expect(issues(when({}, { use: "f", retry: { times: 2 } }))).toEqual([]);
	});
	test("validates the policy values at the when pointer", () => {
		const found = issues(when({ retry: { times: -1 } }));
		expect(found.map((i) => i.pointer)).toEqual(["/stages/0/s/retry/times"]);
	});
	test("rejects the policy on both the when and its run", () => {
		const found = issues(when({ timeout: 5 }, { use: "f", timeout: 9 }));
		expect(found.map((i) => i.code)).toEqual(["invalid_policy"]);
		expect(found[0]?.message).toContain("both");
	});
	test("rejects a policy when run is a strategy, a when or a retry on a value", () => {
		const strategy = { strategy: "$input", cases: { a: { value: 1 } } };
		expect(issues(when({ timeout: 5 }, strategy)).map((i) => i.code)).toEqual([
			"invalid_policy",
		]);
		expect(
			issues(when({ timeout: 5 }, { when: "$input", run: { use: "f" } })).map(
				(i) => i.code,
			),
		).toEqual(["invalid_policy"]);
		expect(
			issues(when({ retry: { times: 1 } }, { value: 1 })).map((i) => i.code),
		).toEqual(["invalid_policy"]);
		expect(issues(when({ capture: false }, { value: 1 }))).toEqual([]);
	});
	test("then was removed: it is an invalid shape that points at run", () => {
		const spec = {
			name: "w",
			stages: [{ s: { when: "$input", then: { value: 1 } } }],
		};
		const found = issues(spec);
		expect(found.map((i) => i.code)).toEqual([
			"invalid_shape",
			"invalid_shape",
		]);
		expect(found[0]?.pointer).toBe("/stages/0/s/then");
		expect(found[0]?.message).toContain('"run"');
		expect(found[1]?.message).toBe("when needs run");
	});
});
