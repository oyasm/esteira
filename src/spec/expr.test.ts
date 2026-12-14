import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError } from "../domain/errors";
import { type Expr, evaluate } from "../domain/expr";
import { inspectExpr } from "../domain/expr-inspect";
import type { PipeSpec, Registry } from "../types";
import { compileSource } from "./expr-compile";
import { inspectSpecExpr } from "./expr-inspect";
import { parseExpr } from "./index";
import { validateSpec } from "./validate";

const state = {
	total: 150,
	user: { vip: true },
	x: "pix",
	a: false,
	list: ["pix", "card"],
};
const check = (text: string) =>
	evaluate(parseExpr(text), (path) => compileSource(path)(state, undefined));

describe("parseExpr", () => {
	test.each<[string, Expr]>([
		[
			"$total > 100 && $user.vip",
			{ and: [{ gt: ["$total", 100] }, "$user.vip"] },
		],
		["!$a", { not: "$a" }],
		["$x == 'pix'", { eq: ["$x", "pix"] }],
		['$x != "pix"', { ne: ["$x", "pix"] }],
		["$a in $list", { in: ["$a", "$list"] }],
		[
			"$total <= 150 || $total >= 1",
			{ or: [{ lte: ["$total", 150] }, { gte: ["$total", 1] }] },
		],
		["($a || $b) && $c", { and: [{ or: ["$a", "$b"] }, "$c"] }],
		["$a || $b && $c", { or: ["$a", { and: ["$b", "$c"] }] }],
		["$a && $b && $c", { and: ["$a", "$b", "$c"] }],
		["!$a == $b", { eq: [{ not: "$a" }, "$b"] }],
		["!($a == $b)", { not: { eq: ["$a", "$b"] } }],
		["true", true],
		["null", null],
		["-2.5 < $n", { lt: [-2.5, "$n"] }],
		["1e3", 1000],
		["'it\\'s'", "it's"],
		["'$not a path'", { $literal: "$not a path" }],
		["  $a   ", "$a"],
	])("%s", (text, expected) => {
		expect(parseExpr(text)).toEqual(expected);
	});

	test("evaluates the README examples", () => {
		expect(check("$total > 100 && $user.vip")).toBe(true);
		expect(check("$total > 200 || !$user.vip")).toBe(false);
		expect(check("$x == 'pix'")).toBe(true);
		expect(check("$x in $list")).toBe(true);
		expect(check("!$a")).toBe(true);
		expect(check("$missing > 1")).toBe(false);
	});

	test.each([
		"",
		"$a &&",
		"&& $a",
		"$a $b",
		"($a",
		"$a)",
		"'open",
		"$a = 1",
		"$a & 1",
		"$",
		"$__proto__",
		"$a.__proto__",
		"foo",
		"1 +",
		"- $a",
		"$a == ",
		"$a #",
	])("rejects %j as invalid_expr with a position", (text) => {
		try {
			parseExpr(text);
		} catch (error) {
			expect(error).toBeInstanceOf(EsteiraError);
			const e = error as EsteiraError;
			expect(e.code).toBe("invalid-spec");
			const issues = e.code === "invalid-spec" ? e.details.issues : [];
			expect(issues[0]?.code).toBe("invalid_expr");
			expect(issues[0]?.message).toMatch(/at position \d+/);
			return;
		}
		throw new Error("did not throw");
	});

	test("limits: deep nesting and too many nodes are refused", () => {
		expect(() => parseExpr(`${"(".repeat(40)}$a${")".repeat(40)}`)).toThrow(
			EsteiraError,
		);
		expect(() => parseExpr(`${"!".repeat(40)}$a`)).toThrow(EsteiraError);
		expect(() =>
			parseExpr(Array.from({ length: 1100 }, () => "$a").join(" && ")),
		).toThrow(EsteiraError);
		expect(
			parseExpr(Array.from({ length: 300 }, () => "$a").join(" && ")),
		).toHaveProperty("and");
	});
});

const registry: Registry = { functions: { f: () => 1, g: () => 2 } };
const spec = (node: unknown): PipeSpec =>
	({
		name: "p",
		stages: [
			{ a: { value: { vip: true, total: 150, method: "pix" } } },
			{ b: node },
		],
	}) as PipeSpec;

describe("expressions in a spec", () => {
	const when = { and: [{ gt: ["$a.total", 100] }, "$a.vip"] };
	const load = (node: unknown, extra: Partial<PipeSpec> = {}) =>
		pipe.fromJSON({ ...spec(node), ...extra } as PipeSpec, registry);
	const stageB = (p: { toJSON(): unknown }) =>
		(p.toJSON() as { stages: unknown[] }).stages[1];

	test("when accepts an expression and toJSON returns the AST as it was read", async () => {
		const node = { when, run: { use: "f" } };
		const p = load(node);
		expect(stageB(p)).toEqual({ b: node });
		expect(await p.run({})).toBe(1);
		const off = load({ when: { not: when }, run: { use: "f" } });
		expect(await off.run({})).toBeUndefined();
	});

	test("strategy accepts an expression that gives a string", async () => {
		const node = {
			strategy: { $literal: "k" },
			cases: { k: { use: "f" }, other: { use: "g" } },
		};
		const p = load(node);
		expect(stageB(p)).toEqual({ b: node });
		expect(await p.run({})).toBe(1);
		const byPath = load({
			...node,
			strategy: "$a.method",
			cases: { pix: { use: "g" } },
		});
		expect(await byPath.run({})).toBe(2);
	});

	test("an expression runs in a sync pipe", () => {
		const p = load(
			{ when: { eq: ["$a.method", "pix"] }, run: { use: "f" } },
			{ mode: "sync" },
		);
		expect(p.run({})).toBe(1);
	});

	test("an invalid expression is an invalid_expr issue with a pointer", () => {
		const issues = validateSpec(
			spec({
				when: { and: [{ xor: [1, 2] }, { eq: [1] }] },
				run: { use: "f" },
			}),
			registry,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_expr", "/stages/1/b/when/and/0/xor"],
			["invalid_expr", "/stages/1/b/when/and/1/eq"],
		]);
		expect(
			validateSpec(
				spec({ strategy: { or: 1 }, cases: { a: { use: "f" } } }),
				registry,
			)[0]?.code,
		).toBe("invalid_expr");
	});

	test.each([
		[{ in: ["$a.method", 3] }, "/stages/1/b/when/in/1"],
		[{ in: ["$a.method", "text"] }, "/stages/1/b/when/in/1"],
		[{ in: ["$a.method", { eq: [1, 1] }] }, "/stages/1/b/when/in/1"],
		[{ and: [] }, "/stages/1/b/when/and"],
		[{ not: { or: [] } }, "/stages/1/b/when/not/or"],
	])("%j is refused as invalid_expr", (when, pointer) => {
		const issues = validateSpec(spec({ when, run: { use: "f" } }), registry);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_expr", pointer],
		]);
	});

	test("in accepts a path or a literal array or object on the right", () => {
		for (const when of [
			{ in: ["$a.method", "$a.list"] },
			{ in: ["$a.method", { $literal: [1, 2] }] },
			{ in: ["$a.method", { $literal: { k: 1 } }] },
		])
			expect(validateSpec(spec({ when, run: { use: "f" } }), registry)).toEqual(
				[],
			);
	});

	test("a syntax error does not say it is a pipe spec", () => {
		expect(() => parseExpr("$a &&")).toThrow(
			/^esteira: invalid expression at position \d+: /,
		);
	});

	test("the paths of an expression are checked like any other path", () => {
		const codes = validateSpec(
			spec({
				when: { and: [{ eq: ["$nope.x", 1] }, { exists: "$a.__proto__" }] },
				run: { use: "f" },
			}),
			registry,
		).map((i) => i.code);
		expect(codes).toEqual(["unknown_path", "invalid_path"]);
	});

	test("an expression over the limits is refused by fromJSON", () => {
		let deep: unknown = "$a.vip";
		for (let i = 0; i < 40; i++) deep = { not: deep };
		expect(() =>
			pipe.fromJSON(spec({ when: deep, run: { use: "f" } }), registry),
		).toThrow(EsteiraError);
	});

	test("plain strings and numbers are still not accepted as a when", () => {
		expect(
			validateSpec(spec({ when: "a", run: { use: "f" } }), registry)[0]?.code,
		).toBe("invalid_path");
		expect(
			validateSpec(spec({ when: 1, run: { use: "f" } }), registry)[0]?.code,
		).toBe("invalid_path");
	});
});

describe("coalesce", () => {
	const read = (values: Record<string, unknown>) => (path: string) =>
		values[path.slice(1)];
	const of = (items: Expr[], values: Record<string, unknown> = {}) =>
		evaluate({ coalesce: items }, read(values));

	test("the first operand that is neither undefined nor null wins", () => {
		expect(of(["$a", "$b", "$c"], { b: 2, c: 3 })).toBe(2);
		expect(of(["$a", "$b", 7], { a: null })).toBe(7);
		expect(of(["$a", { $literal: "untitled" }])).toBe("untitled");
	});

	test("false, 0 and an empty string are kept", () => {
		expect(of(["$a", 1], { a: false })).toBe(false);
		expect(of(["$a", 1], { a: 0 })).toBe(0);
		expect(of(["$a", 1], { a: "" })).toBe("");
	});

	test("an empty list, or no defined operand, is undefined", () => {
		expect(of([])).toBeUndefined();
		expect(of(["$a", null, "$b"])).toBeUndefined();
	});

	test("stops at the first defined operand", () => {
		const seen: string[] = [];
		evaluate({ coalesce: ["$a", "$b", "$c"] }, (path) => {
			seen.push(path);
			return path === "$b" ? 1 : undefined;
		});
		expect(seen).toEqual(["$a", "$b"]);
	});

	test("nests inside and and eq, and holds operators", () => {
		const values = { label: "x", n: 0 };
		expect(
			evaluate(
				{
					and: [
						{ eq: [{ coalesce: ["$missing", "$label"] }, "x"] },
						{ coalesce: ["$n"] },
					],
				},
				read(values),
			),
		).toBe(false);
		expect(
			evaluate({ coalesce: ["$missing", { gt: ["$n", -1] }] }, read(values)),
		).toBe(true);
	});

	test("counts towards the limits", () => {
		let deep: unknown = "$a";
		for (let i = 0; i < 40; i++) deep = { coalesce: [deep] };
		expect(inspectExpr(deep).problems).toHaveLength(1);
		const wide = { coalesce: Array.from({ length: 1100 }, () => "$a") };
		expect(inspectExpr(wide).problems).toHaveLength(1);
		expect(inspectSpecExpr({ coalesce: [] }).problems).toEqual([]);
	});

	test.each<[string, Expr]>([
		["$a ?? $b ?? 1", { coalesce: ["$a", "$b", 1] }],
		["($a ?? $b) && $c", { and: [{ coalesce: ["$a", "$b"] }, "$c"] }],
		["$a ?? ($b && $c)", { coalesce: ["$a", { and: ["$b", "$c"] }] }],
		["($a || $b) ?? $c", { coalesce: [{ or: ["$a", "$b"] }, "$c"] }],
		["$a ?? $b == 1", { coalesce: ["$a", { eq: ["$b", 1] }] }],
		["$a ?? '$5'", { coalesce: ["$a", { $literal: "$5" }] }],
	])("parseExpr(%j)", (text, expected) => {
		expect(parseExpr(text)).toEqual(expected);
	});

	test.each([
		["$a ?? $b && $c", 3],
		["$a && $b ?? $c", 9],
		["$a || $b ?? $c", 9],
		["$a ?? $b || $c", 9],
		["$a ??", 5],
	])("parseExpr(%j) is invalid_expr at position %d", (text, position) => {
		try {
			parseExpr(text);
		} catch (error) {
			const e = error as EsteiraError;
			const issues = e.code === "invalid-spec" ? e.details.issues : [];
			expect(issues[0]?.code).toBe("invalid_expr");
			expect(issues[0]?.message).toContain(`at position ${position} `);
			return;
		}
		throw new Error("did not throw");
	});

	const load = (node: unknown) => pipe.fromJSON(spec(node), registry);

	test("a strategy selects the case by the value of a coalesce", async () => {
		const node = {
			strategy: parseExpr("$a.override ?? $a.method"),
			cases: { pix: { use: "f" }, card: { use: "g" } },
		};
		const p = load(node);
		expect(p.toJSON().stages[1]).toEqual({
			b: node,
		});
		expect(await p.run({})).toBe(1);
	});

	test("a when reads a coalesce as truthy or falsy", async () => {
		expect(
			await load({
				when: { coalesce: ["$a.missing", "$a.vip"] },
				run: { use: "f" },
			}).run({}),
		).toBe(1);
		expect(
			await load({
				when: { coalesce: ["$a.missing", 0] },
				run: { use: "f" },
			}).run({}),
		).toBeUndefined();
	});

	test("an unknown path inside a coalesce is an issue at load", () => {
		const issues = validateSpec(
			spec({ when: { coalesce: ["$a.vip", "$nope"] }, run: { use: "f" } }),
			registry,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["unknown_path", "/stages/1/b/when/coalesce/1"],
		]);
	});
});
