/**
 * Type tests of the chained form, checked by `bun check`: `pipe(name)(...stages).pipe(...stages)`, 1 to 12 stages
 * per call, with the Output inferred when it is omitted (docs/plans/prova-encadeamento). The cases are about the
 * types and live in a function that never runs; the runtime of .pipe is tested in src/declare/chain.test.ts.
 */
import { expect, test } from "bun:test";
import { createEngine } from "./durable";
import type { EngineOptions } from "./durable/engine";
import {
	type PathsOf,
	pipe,
	type Snapshot,
	type StateAt,
	type StepsOf,
} from "./index";
import { fromJSON } from "./spec";
import type { AnyPipe, Pipe } from "./types";

type User = { id: string; tenant: string };
type Orders = { method: "pix" | "card"; total: number };
type Payment = { ok: boolean };
type Review = { by: string };
type Equal<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;
type IsAny<T> = 0 extends 1 & T ? true : false;
type OutputOf<Pp> = Pp extends { run(...a: never[]): infer R }
	? Awaited<R>
	: never;

declare function value<T>(): T;
declare function findUser(id: string): Promise<User>;
declare function fetchOrders(s: { user: User }): Promise<Orders>;

function chainCases() {
	const pay = pipe<Orders, Payment>("pay")(
		{ auth: (s) => s.input.total > 0 },
		{ capture: (s) => ({ ok: s.auth }) },
	);
	const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
		{ raw: (s, ctx) => ({ n: s.input.id.length, t: ctx.parent.user.tenant }) },
		{ profile: (s) => ({ score: s.raw.n }) },
	);

	// ---- twelve classic stages, then .pipe with every node kind inline ----
	const base = pipe<
		{ id: string; list: Orders[] },
		unknown,
		{ tenant: string }
	>("base")(
		{ user: (s) => findUser(s.input.id) },
		{
			parallel: {
				profile: { pipe: enrich, from: (s) => s.user },
				orders: fetchOrders,
			},
			concurrency: 2,
		},
		{
			review: {
				when: (s, ctx) => s.profile.score < 50 && ctx.parent.tenant !== "",
				run: (s) => ({ by: s.user.id }),
			},
		},
		{
			payment: {
				strategy: (s) => s.orders.method,
				cases: {
					pix: (s): Payment => ({ ok: true }),
					card: {
						run: { pipe: pay, from: (s) => s.orders },
						retry: { times: 2 },
					},
				},
			},
		},
		{
			totals: {
				map: (s) => s.input.list,
				run: (s: { input: Orders }) => s.input.total,
			},
		},
		{
			approval: { wait: { validate: (raw): Review => ({ by: String(raw) }) } },
		},
		{
			stamp: {
				run: (s) => new Date(),
				encode: (v: Date) => v.getTime(),
				decode: (x: number) => new Date(x),
			},
		},
		{ s8: (s) => s.totals.length },
		{ s9: (s) => s.s8 + 1 },
		{ s10: (s) => s.s9 + 1 },
		{ s11: (s) => s.s10 + 1 },
		{ s12: (s) => s.s11 + 1 },
	);
	const chained = base.pipe(
		{
			c1: (s, ctx) => {
				const notAny: IsAny<typeof s> = false;
				const user: Equal<typeof s.user, User> = true;
				const profile: Equal<typeof s.profile, { score: number }> = true;
				const review: Equal<typeof s.review, { by: string } | undefined> = true;
				const payment: Equal<typeof s.payment, Payment> = true;
				const totals: Equal<typeof s.totals, number[]> = true;
				const approval: Equal<typeof s.approval, Review> = true;
				const stamp: Equal<typeof s.stamp, Date> = true;
				const s12: Equal<typeof s.s12, number> = true;
				const tenant: string = ctx.parent.tenant;
				return s.s12 + 1;
			},
		},
		{
			parallel: {
				c2: { pipe: pay, from: (s) => s.orders },
				c2b: async (s) => s.c1,
			},
			concurrency: 2,
		},
		{
			c3: {
				when: (s, ctx) => s.c2.ok && ctx.parent.tenant !== "",
				run: { pipe: pay, from: (s) => s.orders },
			},
		},
		{
			c4: {
				strategy: (s) => s.orders.method,
				cases: { pix: (s) => s.c2b, card: { run: (s) => s.c1, timeout: 100 } },
			},
		},
		{
			c5: {
				map: (s) => s.input.list,
				run: (s: { input: Orders }) => s.input.method,
			},
		},
		{
			c6: {
				wait: {
					data: (s) => ({ total: s.c1 }),
					validate: (raw) => Number(raw),
				},
			},
		},
		{ c7: { pipe: enrich, from: (s) => s.user } },
		{
			c8: (s) => {
				const c2: Equal<typeof s.c2, Payment> = true;
				const c3: Equal<typeof s.c3, Payment | undefined> = true;
				const c4: Equal<typeof s.c4, number> = true;
				const c5: Equal<typeof s.c5, ("pix" | "card")[]> = true;
				const c6: Equal<typeof s.c6, number> = true;
				const c7: Equal<typeof s.c7, { score: number }> = true;
				return `${s.user.id}:${s.c6}`;
			},
		},
	);
	const chainedOut: Equal<OutputOf<typeof chained>, string> = true;
	const baseOut: Equal<OutputOf<typeof base>, number> = true;
	chained.run({ id: "u", list: [] }, { parent: { tenant: "t" } });
	// @ts-expect-error the parent of the prefix is still required
	chained.run({ id: "u", list: [] });

	// ---- errors inside a link ----
	// @ts-expect-error a key of the prefix again
	base.pipe({ user: (s) => 1 });
	// @ts-expect-error a key of the prefix again, in a parallel branch
	base.pipe({ parallel: { s8: (s) => 1, z: (s) => 2 } });
	// @ts-expect-error a key repeated inside the link
	base.pipe({ a: (s) => 1 }, { a: (s) => 2 });
	const numbered = pipe<number>("numbered")({ 1: (s) => s.input });
	// @ts-expect-error a key of the prefix written as a number, again as a string
	numbered.pipe({ "1": (s) => 2 });
	// @ts-expect-error a key of the prefix written as a string, again as a number
	pipe<number>("named")({ "1": (s) => s.input }).pipe({ 1: (s) => 2 });
	// @ts-expect-error a branch of the prefix written as a number, again as a string
	pipe<number>("branched")({ parallel: { 1: (s) => s.input } }).pipe({ "1": (s) => 2 });
	// @ts-expect-error a key of the prefix as a string, again as a number in a branch
	pipe<number>("keyed")({ "1": (s) => s.input }).pipe({ parallel: { 1: (s) => 2 } });
	// A different key written as a number is accepted.
	numbered.pipe({ 2: (s) => s[1] + 1 });
	// @ts-expect-error a record with two keys (Many)
	base.pipe({ a: (s) => 1, b: (s) => 2 });
	// @ts-expect-error an empty record (Empty)
	base.pipe({});
	base.pipe({
		// @ts-expect-error a strategy without a case of the union
		z: { strategy: (s) => s.orders.method, cases: { pix: () => 1 } },
	});
	// @ts-expect-error reads a step that has not run
	base.pipe({ a: (s) => s.later }, { later: (s) => 1 });
	// @ts-expect-error a key with a forbidden character
	base.pipe({ "a/b": (s) => 1 });
	const syncBase = pipe.sync<number>("sb")({ a: (s) => s.input });
	syncBase.pipe({ b: (s) => s.a + 1 });
	// @ts-expect-error async function in a sync pipe's link
	syncBase.pipe({ b: async (s) => s.a });
	// @ts-expect-error timeout in a sync pipe's link
	syncBase.pipe({ b: { run: (s) => s.a, timeout: 5 } });

	// ---- Output ----
	const inferred = pipe<number>("inferred")(
		{ a: (s) => s.input },
		{ b: (s) => String(s.a) },
	);
	const inferredOut: Equal<OutputOf<typeof inferred>, string> = true;
	const explicitUnknown = pipe<number, unknown>("u")({ a: (s) => s.input > 0 });
	const unknownOut: Equal<OutputOf<typeof explicitUnknown>, boolean> = true;
	// An explicit any stays any: it is not inferred as unknown is.
	// biome-ignore lint/suspicious/noExplicitAny: the case under test is an explicit any Output
	const explicitAny = pipe<number, any>("any")({ a: (s) => s.input > 0 });
	const anyOut: IsAny<OutputOf<typeof explicitAny>> = true;
	const groupLast = pipe<number>("g")({
		parallel: { a: (s) => s.input, b: async (s) => "x" },
	});
	const groupOut: Equal<
		OutputOf<typeof groupLast>,
		{ readonly a: number; readonly b: string }
	> = true;
	const settledLast = pipe<number>("gs")({
		parallel: { a: (s) => s.input },
		settle: true,
	});
	const settledOut: Equal<
		OutputOf<typeof settledLast>,
		{
			readonly a: { ok: true; value: number } | { ok: false; error: unknown };
		}
	> = true;
	const whenLast = pipe<number>("w")({
		a: { when: (s) => s.input > 0, run: (s) => s.input },
	});
	const whenOut: Equal<OutputOf<typeof whenLast>, number | undefined> = true;
	const syncOut: number = pipe
		.sync<number>("so")({ a: (s) => s.input + 1 })
		.run(1);
	pipe<number, string>("classic")(
		{ a: (s) => s.input },
		// @ts-expect-error the classic pipe<E, O> still checks its last stage against O
		{ b: (s) => s.a + 1 },
	);
	// Links do not check O: the output of the chain is the output of its last stage.
	const relinked = pipe<number, string>("relinked")({
		a: (s) => String(s.input),
	}).pipe({ b: (s) => s.a.length });
	const relinkedOut: Equal<OutputOf<typeof relinked>, number> = true;
	pipe<number>("fixed-bad")({ a: (s) => s.input }).pipe({
		b: (s) => s.a + 1,
		// @ts-expect-error satisfies fixes the contract: the chain gives number, not string
	}) satisfies Pipe<number, string>;
	const fixed = pipe<number>("fixed")({ a: (s) => s.input }).pipe({
		b: (s) => String(s.a),
	}) satisfies Pipe<number, string>;
	const fixedOut: Equal<OutputOf<typeof fixed>, string> = true;

	// ---- untyped pipes: the stages of .pipe see { input: unknown } ----
	const untyped = fromJSON(
		{ name: "j", stages: [{ a: { use: "f" } }] },
		{ functions: { f: () => 1 } },
	);
	const fromUntyped = untyped.pipe({
		b: (s) => {
			const input: Equal<typeof s.input, unknown> = true;
			return 1;
		},
	});
	const untypedSteps: Equal<StepsOf<typeof fromUntyped>, never> = true;

	// ---- twenty-four chained stages: snapshot, steps, paths, state, runFrom ----
	const long = pipe<number>("long")(
		{ s1: (s) => s.input + 1 },
		{
			parallel: {
				s2: {
					pipe: pay,
					from: (s) => ({ method: "pix" as const, total: s.s1 }),
				},
				s2b: async (s) => s.s1,
			},
		},
		{ s3: { when: (s) => s.s2.ok, run: (s) => s.s1 } },
		{
			s4: {
				strategy: (s) => (s.s1 > 0 ? "a" : "b"),
				cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } },
			},
		},
		{
			s5: {
				run: (s) => new Date(),
				encode: (v: Date) => v.getTime(),
				decode: (x: number) => new Date(x),
			},
		},
		{ s6: (s) => s.s5.getTime() },
		{ s7: (s) => s.s6 + 1 },
		{ s8: (s) => s.s7 + 1 },
		{ s9: (s) => s.s8 + 1 },
		{ s10: (s) => s.s9 + 1 },
		{ s11: (s) => s.s10 + 1 },
		{ s12: (s) => s.s11 + 1 },
	).pipe(
		{ s13: (s) => s.s12 + 1 },
		{
			parallel: {
				s14: {
					pipe: pay,
					from: (s) => ({ method: "card" as const, total: s.s13 }),
				},
				s14b: async (s) => s.s13,
			},
		},
		{ s15: { when: (s) => s.s14.ok, run: (s) => s.s13 } },
		{
			s16: {
				strategy: (s) => (s.s13 > 0 ? "a" : "b"),
				cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } },
			},
		},
		{
			s17: {
				run: (s) => new Date(),
				encode: (v: Date) => v.getTime(),
				decode: (x: number) => new Date(x),
			},
		},
		{ s18: (s) => s.s17.getTime() },
		{ s19: (s) => s.s18 + 1 },
		{ s20: { run: (s) => String(s.s19), snapshot: false } },
		{ s21: (s) => s.s20.length },
		{ s22: (s) => s.s21 + 1 },
		{ s23: (s) => s.s22 + 1 },
		{ s24: (s) => String(s.s23) },
	);
	type L = typeof long;
	const longOut: Equal<OutputOf<L>, string> = true;
	const steps: Equal<
		StepsOf<L>,
		| "s1"
		| "s2"
		| "s2b"
		| "s3"
		| "s4"
		| "s5"
		| "s6"
		| "s7"
		| "s8"
		| "s9"
		| "s10"
		| "s11"
		| "s12"
		| "s13"
		| "s14"
		| "s14b"
		| "s15"
		| "s16"
		| "s17"
		| "s18"
		| "s19"
		| "s20"
		| "s21"
		| "s22"
		| "s23"
		| "s24"
	> = true;
	const paths: PathsOf<L>[] = [
		"s2/auth",
		"s14/capture",
		"s16:b",
		"s20",
		"s24",
		"(x)",
	];
	// @ts-expect-error not a path of the pipe
	const badPath: PathsOf<L> = "s25";
	const at20: Equal<StateAt<L, "s20">["s19"], number> = true;
	const at20Date: Equal<StateAt<L, "s20">["s17"], Date> = true;
	// @ts-expect-error s20 has not run when s20 starts
	value<StateAt<L, "s20">>().s20;
	const snap = value<Snapshot<L>>();
	if (snap.at === "s20") {
		const stored: Equal<typeof snap.state.s17, number> = true; // the encoded form
		const s14: Equal<typeof snap.state.s14, Payment> = true;
		// @ts-expect-error s20 is not in the state of a snapshot at s20
		snap.state.s20;
	}
	if (snap.at === null) {
		// @ts-expect-error snapshot: false leaves s20 out of the stored state
		snap.state.s20;
		const last: Equal<typeof snap.state.s24, string> = true;
	}
	const fromS20: Promise<string> = long.runFrom(
		"s20",
		value<StateAt<L, "s20">>(),
	);
	// @ts-expect-error runFrom takes a step of the pipe
	long.runFrom("s25", value<StateAt<L, "s20">>());
	long.resume(snap);

	// ---- assignability: AnyPipe, mounting, createEngine ----
	const anyPipe: AnyPipe = long;
	const anyChained: AnyPipe = chained;
	const whole = pipe<{ input: number }>("whole")({
		a: (s) => s.input.input,
	}).pipe({ b: (s) => s.a + 1 });
	const outer = pipe<number>("outer")(
		{ viaFrom: { pipe: long, from: (s) => s.input } },
		{ direct: whole },
		{
			inRun: { run: { pipe: long, from: (s) => s.input }, retry: { times: 1 } },
		},
		{
			check: (s) => {
				const viaFrom: Equal<typeof s.viaFrom, string> = true;
				const direct: Equal<typeof s.direct, number> = true;
				return s.inRun;
			},
		},
	);
	const outerPaths: PathsOf<typeof outer>[] = [
		"viaFrom/s20",
		"direct/b",
		"inRun/s16:a",
	];
	createEngine({
		...value<Omit<EngineOptions, "pipes">>(),
		pipes: { long, chained, outer, whole },
	});

	// ---- thirty-six stages, 12 + 12 + 12 ----
	const plain36 = pipe<number>("plain36")(
		{ p1: (s) => s.input + 1 },
		{ p2: (s) => s.p1 + 1 },
		{ p3: (s) => s.p2 + 1 },
		{ p4: (s) => s.p3 + 1 },
		{ p5: (s) => s.p4 + 1 },
		{ p6: (s) => s.p5 + 1 },
		{ p7: (s) => s.p6 + 1 },
		{ p8: (s) => s.p7 + 1 },
		{ p9: (s) => s.p8 + 1 },
		{ p10: (s) => s.p9 + 1 },
		{ p11: (s) => s.p10 + 1 },
		{ p12: (s) => s.p11 + 1 },
	)
		.pipe(
			{ p13: (s) => s.p12 + 1 },
			{ p14: (s) => s.p13 + 1 },
			{ p15: (s) => s.p14 + 1 },
			{ p16: (s) => s.p15 + 1 },
			{ p17: (s) => s.p16 + 1 },
			{ p18: (s) => s.p17 + 1 },
			{ p19: (s) => s.p18 + 1 },
			{ p20: (s) => s.p19 + 1 },
			{ p21: (s) => s.p20 + 1 },
			{ p22: (s) => s.p21 + 1 },
			{ p23: (s) => s.p22 + 1 },
			{ p24: (s) => s.p23 + 1 },
		)
		.pipe(
			{ p25: (s) => s.p24 + 1 },
			{ p26: (s) => s.p25 + 1 },
			{ p27: (s) => s.p26 + 1 },
			{ p28: (s) => s.p27 + 1 },
			{ p29: (s) => s.p28 + 1 },
			{ p30: (s) => s.p29 + 1 },
			{ p31: (s) => s.p30 + 1 },
			{ p32: (s) => s.p31 + 1 },
			{ p33: (s) => s.p32 + 1 },
			{ p34: (s) => s.p33 + 1 },
			{ p35: (s) => s.p34 + 1 },
			{ p36: (s) => s.p35 + 1 },
		);
	const out36: Equal<OutputOf<typeof plain36>, number> = true;
	const at36: Equal<StateAt<typeof plain36, "p36">["p1"], number> = true;
}

test("chain type cases are checked by bun check", () => {
	expect(typeof chainCases).toBe("function");
});
