import { describe, expect, test } from "bun:test";
import { fromJSON as load, pipe } from "../compose";
import { codec } from "../declare/nodes";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import type { FnStep } from "../domain/node";
import { versionOf } from "../domain/version";
import { manualClock } from "../exec/clock";
import type {
	Codec,
	Context,
	PipeSpec,
	Registry,
	SnapshotData,
	SpecIssue,
	Template,
} from "../types";
import { compileTemplate, parsePath } from "./paths";
import { toJSON } from "./serialize";
import { validateSpec } from "./validate";

/** fromJSON with the loose signature of spec/build's fromJSON. */
const fromJSON = (spec: unknown, registry: Registry) =>
	load(spec as PipeSpec, registry);

const ctx = (parent: unknown) => ({ parent }) as Context<unknown>;

async function rejection(promise: unknown): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("did not reject");
}

function issuesOf(spec: unknown, registry: Registry = {}): SpecIssue[] {
	return validateSpec(spec, registry);
}
function only(spec: unknown, registry: Registry = {}): SpecIssue {
	const issues = issuesOf(spec, registry);
	expect(issues).toHaveLength(1);
	return issues[0] as SpecIssue;
}

/** The registry of the checkout spec. */
function checkoutRegistry() {
	const enrich = pipe<{ id: string }, { flagged: boolean }>("enrich")(
		{ raw: (s) => s.input.id.length },
		{ profile: (s) => ({ flagged: s.raw > 2 }) },
	);
	const pay = pipe<{ method: string }, string>("pay")(
		{ auth: (s) => `auth:${s.input.method}` },
		{ capture: (s) => `captured ${s.auth}` },
	);
	const registry = {
		functions: {
			findUser: (id: string) => ({ id, tenant: "t" }),
			fetchOrders: (q: { userId: string; limit: number }) => ({
				method: q.userId === "card" ? "card" : "pix",
				limit: q.limit,
			}),
			awaitReview: () => "reviewed",
			payPix: () => "paid with pix",
			payManual: () => "manual",
			build: (s: { user: { id: string }; payment: string }) => ({
				id: `r-${s.user.id}`,
				payment: s.payment,
				at: new Date(0),
			}),
		},
		pipes: { enrich, pay },
		codecs: {
			receipt: codec(
				(r: { id: string; payment: string; at: Date }) => ({
					...r,
					at: r.at.toISOString(),
				}),
				(x: { id: string; payment: string; at: string }) => ({
					...x,
					at: new Date(x.at),
				}),
			),
		},
	} satisfies Registry;
	return registry;
}

const checkoutSpec = {
	name: "checkout",
	mode: "async",
	stages: [
		{ user: { use: "findUser", from: "$input.userId" } },
		{
			parallel: {
				profile: { pipe: "enrich", from: "$user" },
				orders: {
					use: "fetchOrders",
					from: { userId: "$user.id", limit: 10 },
				},
			},
			concurrency: 2,
		},
		{
			review: {
				when: "$profile.flagged",
				run: { use: "awaitReview" },
			},
		},
		{
			payment: {
				strategy: "$orders.method",
				cases: {
					pix: { use: "payPix" },
					card: {
						pipe: "pay",
						from: "$orders",
						retry: { times: 3, delay: 200 },
						timeout: 2000,
					},
				},
				otherwise: { use: "payManual" },
			},
		},
		{ receipt: { use: "build", codec: "receipt", snapshot: false } },
		{
			result: {
				value: {
					id: "$receipt.id",
					user: "$user.id",
					note: { $literal: "$not-a-path" },
				},
			},
		},
	],
} as const satisfies PipeSpec;

describe("paths and templates", () => {
	test("parsePath accepts $input, $a.b.0, $parent.tenant and rejects $, $a..b, $a.__proto__, a.b", () => {
		expect(parsePath("$input")).toEqual({ root: "input", segments: [] });
		expect(parsePath("$a.b.0")).toEqual({ root: "a", segments: ["b", "0"] });
		expect(parsePath("$parent.tenant")).toEqual({
			root: "parent",
			segments: ["tenant"],
		});
		expect(parsePath("$my-step.x")).toEqual({
			root: "my-step",
			segments: ["x"],
		});
		for (const bad of [
			"$",
			"$a..b",
			"$a.__proto__",
			"a.b",
			"$a.01",
			"$1a",
			"$a.b-c",
		])
			expect(parsePath(bad)).toBeUndefined();
	});

	test("templates resolve paths, keep literals, map arrays and objects, and honour $literal", () => {
		const t = compileTemplate({
			id: "$user.id",
			tags: ["$user.tags.0", "x", 1, true, null],
			tenant: "$parent.tenant",
			raw: { $literal: { a: "$user" } },
			text: "plain",
		});
		expect(
			t({ user: { id: "u", tags: ["t0"] } }, ctx({ tenant: "acme" })),
		).toEqual({
			id: "u",
			tags: ["t0", "x", 1, true, null],
			tenant: "acme",
			raw: { a: "$user" },
			text: "plain",
		});
	});

	test("a missing segment resolves to undefined", () => {
		expect(compileTemplate("$a.b.c")({ a: {} })).toBeUndefined();
		expect(compileTemplate("$a.b.c")({ a: null })).toBeUndefined();
		expect(compileTemplate("$nope")({})).toBeUndefined();
	});
});

describe("validation", () => {
	const fn = () => 1;
	const reg: Registry = { functions: { f: fn } };

	test("unknown function: /stages/0/user/use", () => {
		expect(only({ name: "p", stages: [{ user: { use: "x" } }] })).toEqual({
			code: "unknown_function",
			pointer: "/stages/0/user/use",
			path: "user",
			message: 'no function "x" in registry.functions',
		});
	});

	test("unknown pipe: /stages/1/parallel/profile/pipe", () => {
		const issue = only(
			{
				name: "p",
				stages: [
					{ a: { use: "f" } },
					{ parallel: { profile: { pipe: "enrich" }, b: { use: "f" } } },
				],
			},
			reg,
		);
		expect(issue).toMatchObject({
			code: "unknown_pipe",
			pointer: "/stages/1/parallel/profile/pipe",
			path: "profile",
		});
	});

	test("unknown codec, unknown retry.when", () => {
		const issues = issuesOf(
			{
				name: "p",
				stages: [
					{ a: { use: "f", codec: "nope" } },
					{ b: { use: "f", retry: { times: 1, when: "nope" } } },
				],
			},
			reg,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["unknown_codec", "/stages/0/a/codec"],
			["unknown_retry_when", "/stages/1/b/retry/when"],
		]);
	});

	test('unknown path: "$profile.x" before profile runs, pointer /stages/0/user/from', () => {
		const issue = only(
			{
				name: "p",
				stages: [
					{ user: { use: "f", from: "$profile.x" } },
					{ profile: { use: "f" } },
				],
			},
			reg,
		);
		expect(issue).toMatchObject({
			code: "unknown_path",
			pointer: "/stages/0/user/from",
			path: "user",
		});
	});

	test("unknown path: a parallel branch cannot read its sibling", () => {
		const issue = only(
			{
				name: "p",
				stages: [
					{ a: { use: "f" } },
					{
						parallel: {
							x: { use: "f", from: "$a" },
							y: { use: "f", from: { v: "$x" } },
						},
					},
					{ z: { value: ["$x", "$y"] } },
				],
			},
			reg,
		);
		expect(issue).toMatchObject({
			code: "unknown_path",
			pointer: "/stages/1/parallel/y/from/v",
			path: "y",
		});
	});

	test("invalid path", () => {
		expect(
			only({ name: "p", stages: [{ a: { value: "$a..b" } }] }),
		).toMatchObject({ code: "invalid_path", pointer: "/stages/0/a/value" });
		expect(
			only({
				name: "p",
				stages: [{ a: { when: "input", run: { value: 1 } } }],
			}),
		).toMatchObject({ code: "invalid_path", pointer: "/stages/0/a/when" });
	});

	test("duplicate key across stages and between a branch and a stage", () => {
		const issues = issuesOf(
			{
				name: "p",
				stages: [
					{ a: { use: "f" } },
					{ a: { use: "f" } },
					{ parallel: { b: { use: "f" }, a: { use: "f" } } },
				],
			},
			reg,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["duplicate_key", "/stages/1/a"],
			["duplicate_key", "/stages/2/parallel/a"],
		]);
	});

	test("stage with two keys is invalid_shape; node with two kinds is invalid_shape", () => {
		expect(
			only({ name: "p", stages: [{ a: { use: "f" }, b: { use: "f" } }] }, reg),
		).toMatchObject({ code: "invalid_shape", pointer: "/stages/0" });
		expect(
			only({ name: "p", stages: [{ a: { use: "f", value: 1 } }] }, reg),
		).toMatchObject({
			code: "invalid_shape",
			pointer: "/stages/0/a",
			path: "a",
		});
		expect(
			only({ name: "p", stages: [{ a: { use: "f", foo: 1 } }] }, reg),
		).toMatchObject({ code: "invalid_shape", pointer: "/stages/0/a/foo" });
		expect(only({ name: "p", stages: [] })).toMatchObject({
			code: "invalid_shape",
			pointer: "/stages",
		});
		expect(only(null)).toMatchObject({ code: "invalid_shape", pointer: "" });
	});

	test("invalid name and reserved names (input, parent, parallel)", () => {
		const issues = issuesOf(
			{
				name: "p",
				stages: [
					{ "a.b": { use: "f" } },
					{ input: { use: "f" } },
					{ parent: { use: "f" } },
					{ parallel: { parallel: { use: "f" } } },
					{ s: { strategy: "$input", cases: { "x/y": { use: "f" } } } },
				],
			},
			reg,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_name", "/stages/0/a.b"],
			["reserved_name", "/stages/1/input"],
			["reserved_name", "/stages/2/parent"],
			["reserved_name", "/stages/3/parallel/parallel"],
			["invalid_name", "/stages/4/s/cases/x~1y"],
		]);
	});

	test("policy on a strategy is invalid_policy; retry/timeout on value is invalid_policy; a when takes the policy of its run", () => {
		const issues = issuesOf(
			{
				name: "p",
				stages: [
					{
						s: {
							strategy: "$input",
							cases: { a: { use: "f" } },
							retry: { times: 1 },
						},
					},
					{ w: { when: "$input", run: { use: "f" }, timeout: 10 } },
					{ v: { value: 1, retry: { times: 1 }, timeout: 5 } },
				],
			},
			reg,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_policy", "/stages/0/s/retry"],
			["invalid_policy", "/stages/2/v/retry"],
			["invalid_policy", "/stages/2/v/timeout"],
		]);
	});

	test("bad policy values are invalid_policy", () => {
		const issues = issuesOf(
			{
				name: "p",
				stages: [
					{
						a: {
							use: "f",
							retry: { times: -1, delay: 0 },
							timeout: 1.5,
							capture: true,
							snapshot: true,
						},
					},
				],
			},
			reg,
		);
		expect(issues.map((i) => i.pointer)).toEqual([
			"/stages/0/a/retry/times",
			"/stages/0/a/retry/delay",
			"/stages/0/a/timeout",
			"/stages/0/a/capture",
			"/stages/0/a/snapshot",
		]);
		expect(new Set(issues.map((i) => i.code))).toEqual(
			new Set(["invalid_policy"]),
		);
	});

	test("sync spec with timeout, retry.delay or concurrency is invalid_policy", () => {
		const issues = issuesOf(
			{
				name: "p",
				mode: "sync",
				stages: [
					{ a: { use: "f", timeout: 10, retry: { times: 1, delay: 5 } } },
					{ parallel: { b: { use: "f" }, c: { use: "f" } }, concurrency: 1 },
				],
			},
			reg,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_policy", "/stages/0/a/retry/delay"],
			["invalid_policy", "/stages/0/a/timeout"],
			["invalid_policy", "/stages/1/concurrency"],
		]);
	});

	test("sync spec mounting an async pipe is mode_mismatch", () => {
		const asyncPipe = pipe<number>("x")({ a: (s) => s.input });
		const issues = issuesOf(
			{
				name: "p",
				mode: "sync",
				stages: [
					{ a: { pipe: "x" } },
					{
						b: {
							pipe: {
								name: "inline",
								mode: "async",
								stages: [{ c: { use: "f" } }],
							},
						},
					},
				],
			},
			{ ...reg, pipes: { x: asyncPipe } },
		);
		expect(issues.map((i) => [i.code, i.pointer, i.path])).toEqual([
			["mode_mismatch", "/stages/0/a/pipe", "a"],
			["mode_mismatch", "/stages/1/b/pipe/mode", "b"],
		]);
	});

	test("opaque node in a spec is opaque_node", () => {
		expect(
			only({
				name: "p",
				stages: [{ a: { opaque: "step", path: "a", reason: "function" } }],
			}),
		).toMatchObject({ code: "opaque_node", pointer: "/stages/0/a/opaque" });
	});

	test("registry entry of the wrong type is invalid_registry", () => {
		const issues = issuesOf(
			{
				name: "p",
				stages: [
					{ a: { use: "f" } },
					{ b: { pipe: "p" } },
					{ c: { use: "g", codec: "c" } },
				],
			},
			{
				functions: { f: 1 as never, g: fn },
				pipes: { p: {} as never },
				codecs: { c: { encode: 1 } as never },
			},
		);
		expect(issues.map((i) => [i.code, i.pointer, i.path])).toEqual([
			["invalid_registry", "/registry/functions/f", "a"],
			["invalid_registry", "/registry/pipes/p", "b"],
			["invalid_registry", "/registry/codecs/c", "c"],
		]);
	});

	test("all issues are reported at once, in spec order; message names the first and counts the rest", () => {
		let error: unknown;
		try {
			fromJSON(
				{
					name: "checkout",
					stages: [
						{ user: { use: "nope" } },
						{ b: { use: "f", from: "$zzz" } },
						{ c: { value: 1, timeout: 1 } },
					],
				},
				reg,
			);
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(EsteiraError);
		if (!(error instanceof EsteiraError && error.code === "invalid-spec"))
			throw error;
		expect(error.name).toBe("EsteiraError");
		const invalid = error.details;
		expect(invalid.issues.map((i) => i.code)).toEqual([
			"unknown_function",
			"unknown_path",
			"invalid_policy",
		]);
		expect(error.message).toBe(
			'Invalid pipe spec "checkout": no function "nope" in registry.functions at /stages/0/user/use (user) (and 2 more)',
		);
	});
});

describe("execution", () => {
	test("a loaded pipe runs: use with and without from, value, nested registered pipe with from", async () => {
		const inner = pipe<number, number>("inner")({ x: (s) => s.input * 2 });
		const p = fromJSON(
			{
				name: "p",
				stages: [
					{ a: { use: "inc", from: "$input.n" } },
					{ b: { use: "whole" } },
					{ n: { pipe: "inner", from: "$a" } },
					{ out: { value: { a: "$a", n: "$n", b: "$b" } } },
				],
			},
			{
				functions: {
					inc: (n: number) => n + 1,
					whole: (s: { input: { n: number }; a: number }) => s.input.n + s.a,
				},
				pipes: { inner },
			},
		);
		expect(p.mode).toBe("async");
		expect(await p.run({ n: 1 })).toEqual({ a: 2, n: 4, b: 3 });
	});

	test("an inline pipe gets the whole state without from", async () => {
		const p = fromJSON(
			{
				name: "p",
				stages: [
					{ a: { value: 5 } },
					{
						n: {
							pipe: {
								name: "inline",
								stages: [{ x: { value: ["$input.a", "$parent.a"] } }],
							},
						},
					},
				],
			},
			{},
		);
		expect(await p.run(1)).toEqual([5, 5]);
	});

	test("strategy on a path picks the case; numbers and booleans become strings; otherwise catches the rest", async () => {
		const p = fromJSON(
			{
				name: "p",
				stages: [
					{
						pick: {
							strategy: "$input.k",
							cases: {
								a: { value: "A" },
								"1": { value: "one" },
								true: { value: "yes" },
							},
							otherwise: { value: "other" },
						},
					},
				],
			},
			{},
		);
		expect(await p.run({ k: "a" })).toBe("A");
		expect(await p.run({ k: 1 })).toBe("one");
		expect(await p.run({ k: true })).toBe("yes");
		expect(await p.run({ k: "zzz" })).toBe("other");
		expect(await p.run({})).toBe("other");
	});

	test("strategy selector resolving to an object throws a TypeError", async () => {
		const p = fromJSON(
			{
				name: "p",
				stages: [
					{
						pick: {
							strategy: "$input",
							cases: { a: { value: 1 } },
						},
					},
				],
			},
			{},
		);
		const error = await rejection(p.run({ k: 1 }));
		expect(error).toBeInstanceOf(TypeError);
		expect((error as Error).message).toContain(
			'"$input" of "pick" resolved to an object',
		);
		expect(failureOf(error)?.phase).toBe("choice");
	});

	test("when on a path runs then when truthy, and is skipped otherwise", async () => {
		const p = fromJSON(
			{
				name: "p",
				stages: [{ w: { when: "$input.go", run: { value: "ran" } } }],
			},
			{},
		);
		expect(await p.run({ go: 1 })).toBe("ran");
		expect(await p.run({ go: 0 })).toBeUndefined();
	});

	test("parallel with concurrency limits branches", async () => {
		let active = 0;
		let max = 0;
		const slow = async () => {
			active++;
			max = Math.max(max, active);
			await new Promise((r) => setTimeout(r, 2));
			active--;
			return 1;
		};
		const p = fromJSON(
			{
				name: "p",
				stages: [
					{
						parallel: {
							a: { use: "slow" },
							b: { use: "slow" },
							c: { use: "slow" },
							d: { use: "slow" },
						},
						concurrency: 2,
					},
				],
			},
			{ functions: { slow } },
		);
		expect(await p.run(1)).toEqual({ a: 1, b: 1, c: 1, d: 1 });
		expect(max).toBe(2);
	});

	test("retry, timeout, codec and snapshot: false from the spec behave as step options", async () => {
		let calls = 0;
		const p = fromJSON(
			{
				name: "p",
				stages: [
					{
						flaky: {
							use: "flaky",
							retry: { times: 2, delay: 100, when: "always" },
						},
					},
					{ hang: { use: "hang", timeout: 50 } },
				],
			},
			{
				functions: {
					flaky: () => {
						calls++;
						if (calls < 3) throw new Error("again");
						return "ok";
					},
					hang: (_s: unknown, c: Context<unknown>) =>
						new Promise((_r, reject) => {
							c.signal.addEventListener("abort", () => reject(c.signal.reason));
						}),
				},
				retryWhen: { always: () => true },
			},
		);
		const clock = manualClock();
		const result = p.run(1, { clock });
		const caught = rejection(result);
		await clock.runAll();
		const error = await caught;
		expect(calls).toBe(3);
		expect(error).toMatchObject({ code: "timeout" });
		const q = fromJSON(
			{
				name: "q",
				stages: [
					{ at: { use: "now", codec: "date" } },
					{ secret: { use: "secret", snapshot: false } },
					{ end: { value: "$at" } },
				],
			},
			{
				functions: { now: () => new Date(3), secret: () => "s" },
				codecs: {
					date: codec(
						(d: Date) => d.getTime(),
						(n: number) => new Date(n),
					),
				},
			},
		);
		const snapshots: SnapshotData[] = [];
		const out = await q.run(1, {
			onSnapshot: (s) => {
				snapshots.push(s as SnapshotData);
			},
		});
		expect(out).toBeInstanceOf(Date);
		expect(snapshots.at(-1)?.state).toEqual({ at: 3, end: new Date(3) });
	});

	test("$parent reads ctx.parent", async () => {
		const p = fromJSON(
			{ name: "p", stages: [{ t: { value: "$parent.tenant" } }] },
			{},
		);
		expect(await p.run(1, { parent: { tenant: "t" } })).toBe("t");
	});

	test("sync spec builds a sync pipe and run returns a value", () => {
		const p = fromJSON(
			{
				name: "p",
				mode: "sync",
				stages: [{ a: { use: "inc", from: "$input" } }, { b: { value: "$a" } }],
			},
			{ functions: { inc: (n: number) => n + 1 } },
		);
		expect(p.mode).toBe("sync");
		expect(p.run(1)).toBe(2);
	});

	test("sync: a registered function returning a Promise throws EsteiraError sync-violation", () => {
		const p = fromJSON(
			{ name: "p", mode: "sync", stages: [{ a: { use: "later" } }] },
			{ functions: { later: async () => 1 } },
		);
		expect(() => p.run(1)).toThrow(EsteiraError);
	});

	test("snapshot and resume work for a loaded pipe", async () => {
		const runs = { a: 0, b: 0 };
		let fail = true;
		const p = fromJSON(
			{
				name: "p",
				stages: [{ a: { use: "a" } }, { b: { use: "b", from: "$a" } }],
			},
			{
				functions: {
					a: () => {
						runs.a++;
						return 1;
					},
					b: (n: number) => {
						runs.b++;
						if (fail) throw new Error("x");
						return n + 1;
					},
				},
			},
		);
		const error = await rejection(p.run(1, { onSnapshot: () => {} }));
		const snapshot = failureOf(error)?.snapshot;
		fail = false;
		expect(await p.resume(JSON.parse(JSON.stringify(snapshot)))).toBe(2);
		expect(runs).toEqual({ a: 1, b: 2 });
	});

	test("describe() of a loaded pipe equals describe() of the same pipe written in TypeScript", () => {
		const registry = checkoutRegistry();
		const loaded = fromJSON(checkoutSpec, registry);
		const f = registry.functions;
		const written = pipe<{ userId: string }>("checkout")(
			{ user: (s) => f.findUser(s.input.userId) },
			{
				parallel: {
					profile: { pipe: registry.pipes.enrich, from: (s) => s.user },
					orders: (s) => f.fetchOrders({ userId: s.user.id, limit: 10 }),
				},
				concurrency: 2,
			},
			{ review: { when: (s) => s.profile.flagged, run: f.awaitReview } },
			{
				payment: {
					strategy: (s) => s.orders.method,
					cases: {
						pix: f.payPix,
						card: {
							run: { pipe: registry.pipes.pay, from: (s) => s.orders },
							retry: { times: 3, delay: 200 },
							timeout: 2000,
						},
					},
					otherwise: f.payManual,
				},
			},
			{
				receipt: {
					run: (s) => f.build(s),
					codec: registry.codecs.receipt,
					snapshot: false,
				},
			},
			{ result: (s) => ({ id: s.receipt.id }) },
		);
		expect(loaded.describe()).toEqual(written.describe());
	});

	test("the checkout spec runs", async () => {
		const p = fromJSON(checkoutSpec, checkoutRegistry());
		expect(await p.run({ userId: "card" })).toEqual({
			id: "r-card",
			user: "card",
			note: "$not-a-path",
		});
	});
});

describe("round trip and opaque nodes", () => {
	test("toJSON(fromJSON(spec)) deep-equals spec", () => {
		const loaded = fromJSON(checkoutSpec, checkoutRegistry());
		expect(loaded.toJSON()).toEqual({
			format: "esteira-spec/1",
			...(checkoutSpec as unknown as PipeSpec),
		});
		const inline = {
			name: "p",
			mode: "sync",
			stages: [
				{
					n: {
						pipe: { name: "in", stages: [{ x: { value: "$input" } }] },
						from: "$input",
						capture: false,
					},
				},
				{
					m: {
						pipe: { name: "in2", mode: "sync", stages: [{ y: { value: 1 } }] },
					},
				},
			],
		} as const satisfies PipeSpec;
		expect(fromJSON(inline, {}).toJSON()).toEqual({
			format: "esteira-spec/1",
			...(inline as unknown as PipeSpec),
		});
	});

	test("fromJSON(toJSON(p)) has the same version as p", () => {
		const registry = checkoutRegistry();
		const p = fromJSON(checkoutSpec, registry);
		const again = fromJSON(p.toJSON(), registry);
		expect(versionOf(compiledOf(again))).toBe(versionOf(compiledOf(p)));
	});

	test("a TypeScript function becomes { opaque: step, reason: function }", () => {
		const p = pipe<number>("p")({ a: (s) => s.input });
		expect(p.toJSON()).toEqual({
			format: "esteira-spec/1",
			name: "p",
			mode: "async",
			stages: [{ a: { opaque: "step", path: "a", reason: "function" } }],
		});
	});

	test("a TypeScript selector, predicate or from becomes opaque with its reason", () => {
		const inner = pipe<number>("inner")({ x: (s) => s.input });
		const p = pipe<{ k: "a" }>("p")(
			{ s: { strategy: (s) => s.input.k, cases: { a: () => 1 } } },
			{ w: { when: () => true, run: () => 1 } },
			{ n: { pipe: inner, from: () => 1 } },
		);
		expect(p.toJSON().stages).toEqual([
			{ s: { opaque: "strategy", path: "s", reason: "selector" } },
			{ w: { opaque: "when", path: "w", reason: "predicate" } },
			{ n: { opaque: "pipe", path: "n", reason: "from" } },
		]);
	});

	test("retry.delay as a function, capture as a function and an unregistered codec make the node opaque", () => {
		const reg = { functions: { f: () => new Date(0) } };
		const json = fromJSON({ name: "j", stages: [{ x: { use: "f" } }] }, reg);
		const step = (compiledOf(json).byPath.get("x") as FnStep | undefined)
			?.fn as unknown as (s: { input: number }) => Date;
		const p = pipe<number>("p")(
			{ a: { run: step, retry: { times: 1, delay: () => 1 } } },
			{ b: { run: step, capture: () => "x" } },
			{
				c: {
					run: step,
					codec: codec(
						(d: Date) => d.getTime(),
						(n: number) => new Date(n),
					),
				},
			},
			{ d: { run: step, retry: { times: 1, when: () => true } } },
			{ e: { run: step, retry: { times: 2, delay: 5 }, capture: false } },
		);
		expect(p.toJSON().stages).toEqual([
			{ a: { opaque: "step", path: "a", reason: "retry.delay" } },
			{ b: { opaque: "step", path: "b", reason: "capture" } },
			{ c: { opaque: "step", path: "c", reason: "codec" } },
			{ d: { opaque: "step", path: "d", reason: "retry.when" } },
			{ e: { use: "f", retry: { times: 2, delay: 5 }, capture: false } },
		]);
	});

	test("a nested TypeScript pipe mounted directly becomes an inline pipe spec", () => {
		const json = fromJSON(
			{ name: "inner", stages: [{ x: { value: "$input.a" } }] },
			{},
		);
		const p = pipe<number>("p")({ a: (s) => s.input }, { n: json as never });
		expect(p.toJSON().stages[1]).toEqual({
			n: {
				pipe: {
					name: "inner",
					mode: "async",
					stages: [{ x: { value: "$input.a" } }],
				},
			},
		});
	});

	test("a JSON pipe mounted in a TypeScript pipe keeps its spec inside toJSON", () => {
		const json = fromJSON(
			{
				name: "inner",
				stages: [
					{ x: { use: "f", from: "$input" } },
					{ y: { pipe: "deep", from: "$x" } },
				],
			},
			{
				functions: { f: (n: number) => n },
				pipes: { deep: pipe<number>("deep")({ z: (s) => s.input }) },
			},
		);
		const p = pipe<number>("p")({
			n: {
				run: { pipe: json as never, from: (s: { input: number }) => s.input },
				retry: { times: 1 },
			},
		});
		const spec = p.toJSON();
		expect(spec.stages[0]).toEqual({
			n: { opaque: "pipe", path: "n", reason: "from" },
		});
		const q = pipe<number>("q")({ n: json as never });
		expect(q.toJSON().stages[0]).toEqual({
			n: {
				pipe: {
					name: "inner",
					mode: "async",
					stages: [
						{ x: { use: "f", from: "$input" } },
						{ y: { pipe: "deep", from: "$x" } },
					],
				},
			},
		});
	});

	test("toJSON never throws", () => {
		const weird = pipe.sync<number>("w")(
			{ a: (s) => s.input },
			{ parallel: { b: () => 1, c: { when: () => false, run: () => 2 } } },
		);
		expect(() => weird.toJSON()).not.toThrow();
		expect(toJSON(compiledOf(weird)).mode).toBe("sync");
	});
});

describe("afora-shaped spec", () => {
	class EmailTaken extends Error {
		override name = "EmailTaken";
	}
	type User = {
		id: string;
		email: string;
		hash: string;
		tenant: string;
		tags: string[];
	};
	function aforaRegistry(existing: User | undefined) {
		const created: User[] = [];
		const hashPassword = pipe<{ password: string }, string>("HashPassword")({
			hash: (s) => `h(${s.input.password})`,
		});
		const registry: Registry = {
			functions: {
				"users.findByEmail": (args: [string]) =>
					existing?.email === args[0] ? existing : undefined,
				"afora.ensure": (x: {
					kind: string;
					value: unknown;
					error: string;
					details: unknown;
				}) => {
					if (x.kind === "absent" && x.value !== undefined) {
						throw new EmailTaken(JSON.stringify(x.details));
					}
					return true;
				},
				"users.create": (u: User) => {
					created.push(u);
					return u;
				},
			},
			pipes: { HashPassword: hashPassword },
		};
		return { registry, created };
	}
	const spec = {
		name: "register",
		mode: "async",
		stages: [
			{ user: { use: "users.findByEmail", from: ["$input.email"] } },
			{
				_check2: {
					use: "afora.ensure",
					from: {
						kind: "absent",
						value: "$user",
						error: "EmailTaken",
						details: { email: "$input.email", raw: { $literal: "$input" } },
					},
				},
			},
			{ hash: { pipe: "HashPassword", from: { password: "$input.password" } } },
			{
				saved: {
					use: "users.create",
					from: {
						id: "u1",
						email: "$input.email",
						hash: "$hash",
						tenant: "$parent.tenant",
						tags: ["$input.tag"],
					},
				},
			},
			{ result: { value: { user: "$saved", firstTag: "$saved.tags.0" } } },
		],
	} as const satisfies PipeSpec;

	test("afora-shaped spec: register (find, ensure, hash call, create, return) runs and returns the user", async () => {
		const { registry, created } = aforaRegistry(undefined);
		const p = fromJSON(spec, registry);
		const out = await p.run(
			{ email: "a@b.c", password: "pw", tag: "new" },
			{ parent: { tenant: "acme" } },
		);
		expect(out).toEqual({
			user: {
				id: "u1",
				email: "a@b.c",
				hash: "h(pw)",
				tenant: "acme",
				tags: ["new"],
			},
			firstTag: "new",
		});
		expect(created).toHaveLength(1);
	});

	test("afora-shaped spec: ensure fails with the registered error class, unwrapped", async () => {
		const existing = {
			id: "u0",
			email: "a@b.c",
			hash: "",
			tenant: "t",
			tags: [],
		};
		const { registry } = aforaRegistry(existing);
		const p = fromJSON(spec, registry);
		const error = await rejection(
			p.run({ email: "a@b.c", password: "pw", tag: "x" }),
		);
		expect(error).toBeInstanceOf(EmailTaken);
		expect(JSON.parse((error as Error).message)).toEqual({
			email: "a@b.c",
			raw: "$input",
		});
		expect(failureOf(error)?.path).toBe("_check2");
	});
});

describe("types", () => {
	test("spec and registry types", () => {
		const ok = { name: "x", stages: [{ a: { use: "f" } }] } satisfies PipeSpec;
		const both: PipeSpec = {
			name: "x",
			// @ts-expect-error a node with use and pipe together
			stages: [{ a: { use: "f", pipe: "p" } }],
		};
		const valueRetry: PipeSpec = {
			name: "x",
			// @ts-expect-error retry on value
			stages: [{ a: { value: 1, retry: { times: 1 } } }],
		};
		const syncPipe = load(
			{ name: "x", mode: "sync", stages: [{ a: { value: 1 } }] },
			{},
		);
		const syncOut: unknown = syncPipe.run(undefined);
		// @ts-expect-error a sync JSON pipe does not return a Promise
		const notPromise: Promise<unknown> = syncPipe.run(undefined);
		const asyncPipe = load(ok, { functions: { f: () => 1 } });
		const asyncOut: Promise<unknown> = asyncPipe.run(undefined);
		asyncOut.catch(() => {});
		const registry: Registry = {
			functions: { find: (value: { id: string }, c) => [value.id, c.runId] },
			codecs: {
				date: codec(
					(d: Date) => d.toISOString(),
					(x: string) => new Date(x),
				) satisfies Codec<Date, string>,
			},
		};
		// @ts-expect-error a function entry must be a function
		const bad: Registry = { functions: { x: 1 } };
		const t: Template = { a: ["$b", 1, null, { $literal: "$c" }] };
		void [both, valueRetry, syncOut, notPromise, registry, bad, t];
		expect(syncPipe.mode).toBe("sync");
	});
});

describe("when in JSON: run (then was removed)", () => {
	const registry = {
		functions: { twice: (s: unknown) => (s as { input: number }).input * 2 },
	};
	const spec = (target: "run" | "then") =>
		({
			name: "w",
			mode: "async",
			stages: [
				{
					big: {
						when: "$input",
						[target]: { use: "twice", retry: { times: 1 } },
					},
				},
			],
		}) as unknown as PipeSpec;

	test("run validates, runs and round-trips through toJSON", async () => {
		const withRun = fromJSON(spec("run"), registry);
		expect(validateSpec(spec("run"), registry)).toEqual([]);
		expect(await withRun.run(2)).toBe(4);
		expect(await withRun.run(0)).toBeUndefined();
		expect(withRun.toJSON()).toEqual({
			format: "esteira-spec/1",
			...spec("run"),
		});
	});

	test("then is refused: an invalid shape that points at run, and fromJSON throws", () => {
		const found = validateSpec(spec("then"), registry);
		expect(found.map((i) => i.code)).toEqual([
			"invalid_shape",
			"invalid_shape",
		]);
		expect(found[0]?.pointer).toBe("/stages/0/big/then");
		expect(found[0]?.message).toContain('"run"');
		expect(() => fromJSON(spec("then"), registry)).toThrow(EsteiraError);
		const both = {
			name: "w",
			stages: [
				{ big: { when: "$input", run: { value: 1 }, then: { value: 2 } } },
			],
		};
		expect(validateSpec(both, {}).map((i) => i.code)).toEqual([
			"invalid_shape",
		]);
		const neither = { name: "w", stages: [{ big: { when: "$input" } }] };
		expect(validateSpec(neither, {})[0]?.message).toBe("when needs run");
	});

	test("the target of run is validated at its pointer", () => {
		const bad = {
			name: "w",
			stages: [{ big: { when: "$input", run: { use: "nope" } } }],
		};
		expect(validateSpec(bad, {}).map((i) => i.pointer)).toEqual([
			"/stages/0/big/run/use",
		]);
	});
});

describe("when with policy on the node (JSON)", () => {
	test("retry on the when node applies to its target and toJSON writes it inside run", async () => {
		let calls = 0;
		const registry = {
			functions: {
				flaky: () => {
					calls++;
					if (calls < 2) throw new Error("again");
					return "done";
				},
			},
		};
		const spec: import("../types").PipeSpec = {
			name: "w",
			mode: "async",
			stages: [
				{
					x: {
						when: "$input.go",
						run: { use: "flaky" },
						retry: { times: 1 },
					},
				},
			],
		};
		const p = fromJSON(spec, registry);
		expect(await p.run({ go: true })).toBe("done");
		expect(calls).toBe(2);
		expect(p.toJSON().stages[0]).toEqual({
			x: { when: "$input.go", run: { use: "flaky", retry: { times: 1 } } },
		});
	});
});

describe("version and timeout { ms, settle } in JSON", () => {
	const f = (s: { input: number }) => s.input;

	test("spec.version pins the version, and toJSON writes it back", () => {
		const spec = {
			name: "v",
			mode: "sync",
			version: "2026-11",
			stages: [{ a: { use: "f" } }],
		} as const;
		const p = fromJSON(spec, { functions: { f } });
		expect(versionOf(compiledOf(p))).toBe("2026-11");
		expect(p.toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
		const plain = fromJSON(
			{ name: "v", stages: [{ a: { use: "f" } }] },
			{ functions: { f } },
		);
		expect("version" in plain.toJSON()).toBe(false);
	});

	test("a version that is not a non-empty string, or on an inline pipe, is an issue", () => {
		expect(
			issuesOf(
				{ name: "v", version: 1, stages: [{ a: { use: "f" } }] },
				{ functions: { f } },
			).map((i) => [i.code, i.pointer]),
		).toEqual([["invalid_shape", "/version"]]);
		expect(
			issuesOf(
				{
					name: "v",
					stages: [
						{
							a: {
								pipe: {
									name: "i",
									version: "1",
									stages: [{ b: { use: "f" } }],
								},
							},
						},
					],
				},
				{ functions: { f } },
			).map((i) => [i.code, i.pointer]),
		).toEqual([["invalid_shape", "/stages/0/a/pipe/version"]]);
	});

	test("timeout { ms, settle } builds the policy and round-trips", async () => {
		const spec = {
			name: "t",
			mode: "async",
			stages: [
				{
					a: {
						use: "f",
						timeout: { ms: 50, settle: true },
						retry: { times: 1 },
					},
				},
			],
		} as const;
		const p = fromJSON(spec, { functions: { f } });
		expect(p.toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
		const node = compiledOf(p).byPath.get("a") as FnStep;
		expect(node.options).toMatchObject({ timeout: 50, timeoutSettle: true });
		expect(await p.run(4)).toBe(4);
		const short = fromJSON(
			{ name: "t", stages: [{ a: { use: "f", timeout: { ms: 50 } } }] },
			{ functions: { f } },
		);
		expect(short.toJSON().stages).toEqual([{ a: { use: "f", timeout: 50 } }]);
	});

	test("malformed timeout objects and timeout in sync are invalid_policy", () => {
		const issues = (timeout: unknown, mode = "async") =>
			issuesOf(
				{ name: "t", mode, stages: [{ a: { use: "f", timeout } }] },
				{ functions: { f } },
			).map((i) => [i.code, i.pointer]);
		expect(issues({ ms: 0 })).toEqual([
			["invalid_policy", "/stages/0/a/timeout/ms"],
		]);
		expect(issues({ ms: 5, settle: false })).toEqual([
			["invalid_policy", "/stages/0/a/timeout/settle"],
		]);
		expect(issues({ ms: 5, x: 1 })).toEqual([
			["invalid_policy", "/stages/0/a/timeout/x"],
		]);
		expect(issues("5")).toEqual([["invalid_policy", "/stages/0/a/timeout"]]);
		expect(issues({ ms: 5, settle: true }, "sync")).toEqual([
			["invalid_policy", "/stages/0/a/timeout"],
		]);
		expect(issues({ ms: 5, settle: true })).toEqual([]);
	});
});

describe("toJSON({ registry }): a pipe declared in TypeScript as a spec", () => {
	type Order = { id: string; total: number };
	const findOrder = (s: { input: string }): Order => ({
		id: s.input,
		total: s.input.length,
	});
	const charge = (s: { order: Order }) => `charged ${s.order.total}`;
	const refund = (charged: string) => `refund of ${charged}`;
	const refundWithState = (charged: string, s: { order: Order }) =>
		`${charged} ${s.order.id}`;
	const approve = (raw: unknown) => raw as { ok: boolean };
	const isNetwork = (error: unknown) => error instanceof RangeError;
	const dates = codec(
		(v: Date) => v.getTime(),
		(x: number) => new Date(x),
	);
	const stamp = () => new Date(5);
	const registry = {
		functions: {
			findOrder,
			charge,
			refund,
			// an undo of (output, state): not a registered function by its type, held here to stay opaque
			refundWithState: refundWithState as never,
			approve,
			stamp,
		},
		retryWhen: { isNetwork },
		codecs: { dates },
	};

	const flow = pipe<string, Date>("flow")(
		{ order: findOrder },
		{
			charge: {
				run: charge,
				retry: { times: 2, when: isNetwork },
				undo: refund,
			},
		},
		{ parallel: { at: { run: stamp, codec: dates }, again: findOrder } },
		{ done: { run: stamp, encode: dates.encode, decode: dates.decode } },
	);

	test("registered functions, retry conditions, codecs and undos are written by name", () => {
		expect(flow.toJSON({ registry })).toEqual({
			format: "esteira-spec/1",
			name: "flow",
			mode: "async",
			stages: [
				{ order: { use: "findOrder" } },
				{
					charge: {
						use: "charge",
						retry: { times: 2, when: "isNetwork" },
						undo: { use: "refund" },
					},
				},
				{
					parallel: {
						at: { use: "stamp", codec: "dates" },
						again: { use: "findOrder" },
					},
				},
				{ done: { use: "stamp", codec: "dates" } },
			],
		});
	});

	test("the spec loads over the same registry: same describe, version and output", async () => {
		const spec = flow.toJSON({ registry });
		expect(validateSpec(spec, registry)).toEqual([]);
		const again = fromJSON(spec, registry);
		expect(again.describe()).toEqual(flow.describe());
		expect(versionOf(compiledOf(again))).toBe(versionOf(compiledOf(flow)));
		expect(await again.run("abc")).toEqual(await flow.run("abc"));
		expect(again.toJSON()).toEqual(spec);
	});

	test("without a registry, and for JSON.stringify, the nodes stay opaque", () => {
		const bare = flow.toJSON();
		expect(bare.stages[0]).toEqual({
			order: { opaque: "step", path: "order", reason: "function" },
		});
		expect(JSON.parse(JSON.stringify(flow))).toEqual(
			JSON.parse(JSON.stringify(bare)),
		);
		expect(JSON.parse(JSON.stringify({ flow })).flow).toEqual(
			JSON.parse(JSON.stringify(bare)),
		);
		expect(flow.toJSON({})).toEqual(bare);
		expect(flow.toJSON({ registry: {} })).toEqual(bare);
	});

	test("what the registry does not hold, or JSON cannot say, stays opaque", () => {
		const p = pipe<string>("p")(
			{ order: findOrder },
			{ inline: (s) => s.order.id },
			{ undone: { run: charge, undo: refundWithState } },
			{
				pick: {
					strategy: (s) => (s.order.total > 1 ? "a" : "b"),
					cases: { a: charge, b: charge },
				},
			},
			{ ask: { wait: { validate: approve } } },
			{ maybe: { when: (s) => s.ask.ok, run: charge } },
		);
		const stages = p.toJSON({ registry }).stages as unknown as Record<
			string,
			Record<string, unknown>
		>[];
		expect(stages[0]).toEqual({ order: { use: "findOrder" } });
		expect(stages[1]?.inline).toMatchObject({
			opaque: "step",
			reason: "function",
		});
		expect(stages[2]?.undone).toMatchObject({ opaque: "step", reason: "undo" });
		expect(stages[3]?.pick).toMatchObject({
			opaque: "strategy",
			reason: "selector",
		});
		expect(stages[4]).toEqual({ ask: { wait: { validate: "approve" } } });
		expect(stages[5]?.maybe).toMatchObject({
			opaque: "when",
			reason: "predicate",
		});
	});

	test("a mounted pipe is written inline, with its registered steps", () => {
		const inner = pipe<{ order: Order }, Date>("inner")({ pay: stamp });
		const outer = pipe<string>("outer")({ order: findOrder }, { paid: inner });
		expect(outer.toJSON({ registry }).stages[1]).toEqual({
			paid: {
				pipe: {
					name: "inner",
					mode: "async",
					stages: [{ pay: { use: "stamp" } }],
				},
			},
		});
	});
});
