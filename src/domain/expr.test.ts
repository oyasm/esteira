import { describe, expect, test } from "bun:test";
import { type Expr, evaluate, MAX_EXPR_DEPTH, MAX_EXPR_NODES } from "./expr";
import { inspectExpr } from "./expr-inspect";

const state: Record<string, unknown> = {
	n: 5,
	big: 200,
	s: "pix",
	t: true,
	nil: null,
	zero: 0,
	list: ["pix", "card", 3, { a: 1 }],
	obj: { a: { b: [1, 2] }, key: 1 },
	user: { vip: true, name: "ana" },
};
const read = (path: string): unknown =>
	path
		.slice(1)
		.split(".")
		.reduce<unknown>(
			(value, key) => (value as Record<string, unknown> | undefined)?.[key],
			state,
		);
const run = (expr: unknown) => evaluate(expr as Expr, read);

describe("evaluate: operands", () => {
	test.each<[string, unknown, unknown]>([
		["path", "$n", 5],
		["nested path", "$obj.a.b.1", 2],
		["missing path", "$nope.x", undefined],
		["plain string", "pix", "pix"],
		["number", 3, 3],
		["boolean", false, false],
		["null", null, null],
		["$literal of a $ string", { $literal: "$n" }, "$n"],
		["$literal of an object", { $literal: { a: 1 } }, { a: 1 }],
	])("%s", (_name, expr, expected) => {
		expect(run(expr)).toEqual(expected);
	});
});

describe("evaluate: operators", () => {
	test.each<[string, unknown, boolean]>([
		["eq numbers", { eq: ["$n", 5] }, true],
		["eq different types is false", { eq: ["$n", "5"] }, false],
		[
			"eq deep objects",
			{ eq: ["$user", { $literal: { vip: true, name: "ana" } }] },
			true,
		],
		[
			"eq deep objects, key order",
			{ eq: ["$user", { $literal: { name: "ana", vip: true } }] },
			true,
		],
		[
			"eq arrays differ",
			{ eq: [{ $literal: [1, 2] }, { $literal: [1, 3] }] },
			false,
		],
		["eq array vs object", { eq: [{ $literal: [] }, { $literal: {} }] }, false],
		["eq null and missing", { eq: ["$nil", "$missing"] }, false],
		["eq missing and missing", { eq: ["$a", "$b"] }, true],
		["ne", { ne: ["$s", "card"] }, true],
		["lt numbers", { lt: ["$n", 6] }, true],
		["lt equal", { lt: ["$n", 5] }, false],
		["lte equal", { lte: ["$n", 5] }, true],
		["gt", { gt: ["$big", 100] }, true],
		["gte", { gte: ["$big", 200] }, true],
		["gt strings", { gt: ["b", "a"] }, true],
		["gt mixed types", { gt: ["$big", "100"] }, false],
		["lt mixed types", { lt: ["$big", "100"] }, false],
		["lte null", { lte: ["$nil", 1] }, false],
		["lt missing", { lt: ["$missing", 1] }, false],
		["gte NaN-free missing", { gte: ["$missing", "$missing"] }, false],
		["in array", { in: ["$s", "$list"] }, true],
		["in array deep", { in: [{ $literal: { a: 1 } }, "$list"] }, true],
		["in array absent", { in: ["cash", "$list"] }, false],
		["in object key", { in: ["key", "$obj"] }, true],
		["in object, number key", { in: [1, "$obj"] }, false],
		["in object, inherited key", { in: ["constructor", "$obj"] }, false],
		["in missing", { in: ["a", "$missing"] }, false],
		["in string is not supported", { in: ["i", "$s"] }, false],
		["and all", { and: ["$t", { gt: ["$n", 1] }] }, true],
		["and one false", { and: ["$t", "$zero"] }, false],
		["and empty", { and: [] }, true],
		["or one", { or: ["$zero", "$t"] }, true],
		["or none", { or: ["$zero", "$missing"] }, false],
		["or empty", { or: [] }, false],
		["not", { not: "$zero" }, true],
		["not true", { not: "$t" }, false],
		["exists", { exists: "$user.vip" }, true],
		["exists missing", { exists: "$user.nope" }, false],
		["exists null is defined", { exists: "$nil" }, true],
		["exists zero", { exists: "$zero" }, true],
	])("%s", (_name, expr, expected) => {
		expect(run(expr)).toBe(expected);
	});

	test("malformed operators give false or undefined and never throw", () => {
		expect(run({ eq: 1 })).toBe(false);
		expect(run({ eq: [1] })).toBe(false);
		expect(run({ and: "x" })).toBe(false);
		expect(run({ exists: "x" })).toBe(false);
		expect(run({ nope: [1, 2] })).toBeUndefined();
		expect(run({ constructor: [] })).toBeUndefined();
		expect(run({ eq: [1, 1], and: [] })).toBeUndefined();
		expect(run(undefined)).toBeUndefined();
		expect(run([1, 2])).toBeUndefined();
	});

	test("a resolver that throws reads as undefined", () => {
		expect(
			evaluate("$x", () => {
				throw new Error("boom");
			}),
		).toBeUndefined();
	});

	test("an expression deeper than the limit is cut, not recursed into", () => {
		let deep: unknown = "$t";
		for (let i = 0; i < MAX_EXPR_DEPTH + 5; i++) deep = { not: deep };
		for (let i = 0; i < 100000; i++) deep = { not: deep };
		expect(() => run(deep)).not.toThrow();
	});
});

describe("inspectExpr", () => {
	test("a valid expression has no problems and lists its paths", () => {
		const report = inspectExpr({
			and: [{ gt: ["$total", 100] }, { exists: "$user.vip" }, { not: "$x" }],
		});
		expect(report.problems).toEqual([]);
		expect(report.paths.map((p) => p.path)).toEqual([
			"$total",
			"$user.vip",
			"$x",
		]);
		expect(report.paths[0]?.pointer).toBe("/and/0/gt/0");
	});

	test.each<[string, unknown, string]>([
		["unknown operator", { xor: [1, 2] }, "/xor"],
		["two keys", { eq: [1, 1], ne: [1, 1] }, ""],
		["empty object", {}, ""],
		["pair of one", { eq: [1] }, "/eq"],
		["pair of three", { lt: [1, 2, 3] }, "/lt"],
		["and not a list", { and: 1 }, "/and"],
		["exists not a path", { exists: "user" }, "/exists"],
		["array", [1, 2], ""],
		["undefined", undefined, ""],
		["NaN", Number.NaN, ""],
		["Infinity inside", { not: Number.POSITIVE_INFINITY }, "/not"],
		["function", () => 1, ""],
		["bad operand", { not: { bad: 1 } }, "/not/bad"],
	])("reports %s", (_name, expr, pointer) => {
		const { problems } = inspectExpr(expr);
		expect(problems.length).toBeGreaterThan(0);
		expect(problems[0]?.pointer).toBe(pointer);
	});

	test("depth over 32 is reported once and not descended", () => {
		let deep: unknown = "$t";
		for (let i = 0; i < 100; i++) deep = { not: deep };
		const { problems } = inspectExpr(deep);
		expect(problems).toHaveLength(1);
		expect(problems[0]?.message).toContain("32");
		let ok: unknown = "$t";
		for (let i = 0; i < MAX_EXPR_DEPTH; i++) ok = { not: ok };
		expect(inspectExpr(ok).problems).toEqual([]);
	});

	test("more than 1000 nodes is reported once", () => {
		const wide = { and: Array.from({ length: MAX_EXPR_NODES }, () => 1) };
		const { problems } = inspectExpr(wide);
		expect(problems).toHaveLength(1);
		expect(problems[0]?.message).toContain("1000");
		expect(
			inspectExpr({ and: Array.from({ length: MAX_EXPR_NODES - 1 }, () => 1) })
				.problems,
		).toEqual([]);
	});
});

/** mulberry32: a small seeded PRNG, so the fuzz is the same on every run. */
function prng(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const PATHS = ["$n", "$s", "$list", "$obj.a.b", "$missing", "$user.vip"];
const BINARY = ["eq", "ne", "lt", "lte", "gt", "gte", "in"];

function valid(rand: () => number, depth: number): Expr {
	const pick = <T>(items: readonly T[]): T =>
		items[Math.floor(rand() * items.length)] as T;
	const kind = depth <= 0 ? rand() * 5 : rand() * 11;
	if (kind < 1) return pick(PATHS) as Expr;
	if (kind < 2) return pick([0, 1, -3, 2.5, 100]);
	if (kind < 3) return pick(["pix", "", "a b", true, false, null]);
	if (kind < 4)
		return { $literal: pick(["$x", [1, { a: 2 }], { b: null }, 7]) };
	if (kind < 5) return { exists: pick(PATHS) } as Expr;
	if (kind < 8)
		return {
			[pick(BINARY)]: [valid(rand, depth - 1), valid(rand, depth - 1)],
		} as Expr;
	if (kind < 10) {
		const items = Array.from({ length: Math.floor(rand() * 4) }, () =>
			valid(rand, depth - 1),
		);
		return { [rand() < 0.5 ? "and" : "or"]: items } as Expr;
	}
	return { not: valid(rand, depth - 1) };
}

/** Replaces one random node of a valid expression with something that is not an expression. */
function corrupt(rand: () => number, expr: unknown): unknown {
	const bad: unknown[] = [
		{ xor: [1, 2] },
		{ eq: [1] },
		{ and: 1 },
		{ exists: "nope" },
		{ eq: [1, 1], ne: [1, 1] },
		[1],
		undefined,
		Number.NaN,
		() => 1,
		{},
	];
	const choice = bad[Math.floor(rand() * bad.length)];
	if (
		typeof expr !== "object" ||
		expr === null ||
		"$literal" in expr ||
		rand() < 0.3
	)
		return choice;
	const [key] = Object.keys(expr);
	const arg = (expr as Record<string, unknown>)[key as string];
	if (key === "exists") return { exists: choice };
	if (key === "not") return { not: corrupt(rand, arg) };
	const list = [...(arg as unknown[])];
	if (list.length === 0) return choice;
	const at = Math.floor(rand() * list.length);
	list[at] = corrupt(rand, list[at]);
	return { [key as string]: list };
}

describe("fuzz (seed 20260501)", () => {
	test("5000 expressions: evaluate never throws, valid ones inspect clean, corrupted ones are reported", () => {
		const rand = prng(20260501);
		let validCount = 0;
		let invalidCount = 0;
		for (let i = 0; i < 5000; i++) {
			const expr = valid(rand, 1 + Math.floor(rand() * 5));
			const broken = i % 2 === 1;
			const input = broken ? corrupt(rand, expr) : expr;
			expect(() => evaluate(input as Expr, read)).not.toThrow();
			const { problems } = inspectExpr(input);
			if (broken) {
				invalidCount++;
				expect(problems.length).toBeGreaterThan(0);
			} else {
				validCount++;
				expect(problems).toEqual([]);
			}
		}
		expect([validCount, invalidCount]).toEqual([2500, 2500]);
	});

	test("random garbage never throws in evaluate or inspect", () => {
		const rand = prng(7);
		const atoms: unknown[] = [
			1,
			"x",
			"$n",
			null,
			undefined,
			true,
			[],
			{},
			Symbol("s"),
			10n,
		];
		const garbage = (depth: number): unknown => {
			const r = rand();
			if (depth <= 0 || r < 0.3)
				return atoms[Math.floor(rand() * atoms.length)];
			const keys = [
				"eq",
				"and",
				"not",
				"in",
				"exists",
				"$literal",
				"__proto__",
				"x",
			];
			const key = keys[Math.floor(rand() * keys.length)] as string;
			const inner = [garbage(depth - 1), garbage(depth - 1)];
			return r < 0.6 ? { [key]: inner } : r < 0.8 ? { [key]: inner[0] } : inner;
		};
		for (let i = 0; i < 2000; i++) {
			const value = garbage(6);
			expect(() => evaluate(value as Expr, read)).not.toThrow();
			expect(() => inspectExpr(value)).not.toThrow();
		}
	});
});
