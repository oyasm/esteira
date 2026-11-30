/**
 * Type tests, checked by `bun check`: inference without annotations, and every misuse that must not compile
 * (each `@ts-expect-error` must be used). The cases live in a function that never runs, because several
 * declarations are invalid on purpose and would throw EsteiraError "declaration".
 */
import { expect, test } from "bun:test";
import {
	codec,
	type PathsOf,
	pipe,
	type Snapshot,
	type StateAt,
	type StateOf,
	type StepsOf,
} from "./index";
import type { SnapshotData, UntypedPipe } from "./types";

type User = { id: string; tenant: string };
type Profile = { score: number };
type Orders = { method: "pix" | "card"; total: number };
type Payment = { ok: boolean };
type Receipt = { id: string };
type Review = { by: string };
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type IsAny<T> = 0 extends 1 & T ? true : false;

declare function findUser(id: string): Promise<User>;
declare function fetchOrders(s: { user: User }): Promise<Orders>;
declare function awaitReview(s: { user: User }): Promise<Review>;
declare function payPix(s: { orders: Orders }): Promise<Payment>;
declare function build(u: User, p: Payment): Receipt;
declare function value<T>(): T;

function typeCases() {
	const enrich = pipe<User, Profile, { user: User }>("enrich")(
		{ raw: (s, ctx) => ({ n: s.input.id.length, t: ctx.parent.user.tenant }) },
		{ profile: (s) => ({ score: s.raw.n }) },
	);
	const pay = pipe<Orders, Payment>("pay")({ auth: (s) => s.input.total > 0 }, { capture: (s) => ({ ok: s.auth }) });

	// ---- the checkout example ----
	const checkout = pipe<{ userId: string }, Receipt, { tenant: string }>("checkout")(
		{ user: (s) => findUser(s.input.userId) },
		{ parallel: { profile: { pipe: enrich, from: (s) => s.user }, orders: fetchOrders }, concurrency: 2 },
		{ review: { when: (s, ctx) => s.profile.score < 50 && ctx.parent.tenant !== "", run: awaitReview } },
		{
			payment: {
				strategy: (s) => s.orders.method,
				cases: {
					pix: payPix,
					card: { run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
				},
			},
		},
		{ stamp: { run: (s) => new Date(), encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) } },
		{ secret: { run: (s) => s.user.id, snapshot: false, capture: false } },
		{
			receipt: (s) => {
				const notAny: IsAny<typeof s> = false;
				const payment: Equal<typeof s.payment, Payment> = true;
				const review: Equal<typeof s.review, Review | undefined> = true;
				const stamp: Equal<typeof s.stamp, Date> = true;
				return build(s.user, s.payment);
			},
		},
	);
	type P = typeof checkout;

	// ---- inference ----
	pipe<{ o: Orders; k: string }>("inf")(
		{ orders: (s) => s.input.o },
		{ w: { when: (s) => s.orders.total > 0, run: { pipe: pay, from: (s) => s.orders } } },
		{
			check: (s) => {
				const a: Equal<typeof s.w, Payment | undefined> = true;
				return s.w;
			},
		},
	);
	pipe<{ o: Orders; k: string }>("inf2")(
		{ orders: (s) => s.input.o },
		{ z3: { strategy: (s) => s.input.k, cases: { a: () => 1 }, otherwise: (s) => s.input.k } },
		{
			check: (s) => {
				const a: Equal<typeof s.z3, string | number> = true;
				return 1;
			},
		},
	);
	pipe<number>("codec")(
		{ stamp: { run: (s) => new Date(), codec: codec((v: Date) => v.toISOString(), (x) => new Date(x)) } },
		{ stamp2: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
		{ check: (s) => s.stamp.getTime() + s.stamp2.getTime() },
	);
	pipe<number, unknown, { tenant: string }>("ctx")(
		{ a: (s, ctx) => ctx.parent.tenant },
		{ b: { when: (s, ctx) => ctx.parent.tenant === "", run: (s, ctx) => ctx.parent.tenant } },
	);
	const syncPay = pipe.sync<Orders, number>("sp")({ a: (s) => s.input.total });
	pipe<Orders>("syncInAsync")({ a: { pipe: syncPay, from: (s) => s.input } }, { b: (s) => s.a + 1 });
	const syncWhole = pipe.sync<{ input: Orders }, number>("sw")({ a: (s) => s.input.input.total });
	pipe<Orders>("syncDirect")({ a: syncWhole }, { b: (s) => s.a + 1 });
	pipe<Orders>("mountNoFrom")({ x: (s) => 1 }, { a: { pipe: syncWhole } }, { b: (s) => s.a + s.x });
	pipe<Orders>("runPipe")({ x: (s) => 1 }, { a: { run: { pipe: syncWhole }, retry: { times: 1 } } }, { b: (s) => s.a + s.x });
	pipe<number>("ok15")(
		{ user: () => ({ id: "", tenant: "" }) },
		{ p: { pipe: enrich, from: (s) => s.user } },
		{ q: (s) => s.p.score },
	);
	pipe<number>("flags")({ a: (s) => s.input }, { b: { run: (s) => s.a, capture: (v) => v } }, { c: (s) => s.b + 1 });
	pipe.sync<number>("syncRetry")({ a: { run: (s) => s.input, retry: { times: 2, when: (e) => e instanceof Error } } });
	const loose = value<UntypedPipe<"async">>();
	pipe<number>("untyped")({ a: { pipe: loose, from: (s) => s.input } }, { b: (s) => s.a });
	const twelve = pipe<number, number>("twelve")(
		{ s1: (s) => s.input + 1 },
		{ s2: (s) => s.s1 + 1 },
		{ s3: (s) => s.s2 + 1 },
		{ s4: (s) => s.s3 + 1 },
		{ s5: (s) => s.s4 + 1 },
		{ s6: (s) => s.s5 + 1 },
		{ s7: (s) => s.s6 + 1 },
		{ s8: (s) => s.s7 + 1 },
		{ s9: (s) => s.s8 + 1 },
		{ s10: (s) => s.s9 + 1 },
		{ s11: (s) => s.s10 + 1 },
		{ s12: (s) => s.s11 + s.input },
	);
	const twelveOut: Promise<number> = twelve.run(1);

	// ---- errors ----
	// @ts-expect-error a pipe used directly needs an entry that accepts the whole state (use { pipe, from })
	pipe<Orders>("e0")({ a: syncPay });
	// @ts-expect-error the entry does not accept the state when from is left out
	pipe<Orders>("e0b")({ x: (s) => 1 }, { a: { pipe: syncPay } });
	// @ts-expect-error duplicate key
	pipe<number>("e1")({ a: (s) => 1 }, { a: (s) => 2 });
	// @ts-expect-error duplicate key inside parallel
	pipe<number>("e2")({ a: (s) => 1 }, { parallel: { a: (s) => 2, b: (s) => 3 } });
	// @ts-expect-error a key written as a number, then as a string
	pipe<number>("e2b")({ 1: (s) => 1 }, { "1": (s) => 2 });
	// @ts-expect-error a key written as a string, then as a number
	pipe<number>("e2c")({ "1": (s) => 1 }, { 1: (s) => 2 });
	// @ts-expect-error a parallel branch written as a number, then a key as a string
	pipe<number>("e2d")({ parallel: { 1: (s) => 1 } }, { "1": (s) => 2 });
	// @ts-expect-error a key written as a string, then a parallel branch as a number
	pipe<number>("e2e")({ "1": (s) => 1 }, { parallel: { 1: (s) => 2 } });
	// @ts-expect-error reserved name input
	pipe<number>("e3")({ input: (s) => 1 });
	// @ts-expect-error name with /
	pipe<number>("e4a")({ "a/b": (s) => 1 });
	// @ts-expect-error name with :
	pipe<number>("e4b")({ "a:b": (s) => 1 });
	// @ts-expect-error name with +
	pipe<number>("e4c")({ "a+b": (s) => 1 });
	// @ts-expect-error name with (
	pipe<number>("e4d")({ "a(b": (s) => 1 });
	// @ts-expect-error name starting with $
	pipe<number>("e4e")({ $a: (s) => 1 });
	// @ts-expect-error name starting with ~
	pipe<number>("e4f")({ "~a": (s) => 1 });
	// @ts-expect-error empty name
	pipe<number>("e4g")({ "": (s) => 1 });
	// @ts-expect-error record with two keys
	pipe<number>("e5")({ a: (s) => 1, b: (s) => 2 });
	// @ts-expect-error empty record
	pipe<number>("e6")({ a: (s) => 1 }, {});
	// @ts-expect-error strategy missing a case
	pipe<Orders>("e7")({ z: { strategy: (s) => s.input.method, cases: { pix: () => 1 } } });
	// @ts-expect-error strategy over string without otherwise
	pipe<string>("e8")({ z: { strategy: (s) => s.input, cases: { a: () => 1 } } });
	// @ts-expect-error reads a step that has not run
	pipe<number>("e9")({ a: (s) => s.b });
	// @ts-expect-error async function in pipe.sync
	pipe.sync<number>("e10")({ a: async (s) => 1 });
	// @ts-expect-error async pipe mounted in pipe.sync
	pipe.sync<Orders>("e11")({ a: { pipe: pay, from: (s) => s.input } });
	// @ts-expect-error timeout in pipe.sync
	pipe.sync<number>("e12")({ a: { run: (s) => 1, timeout: 5 } });
	// @ts-expect-error the object form of timeout in pipe.sync
	pipe.sync<number>("e12b")({ a: { run: (s) => 1, timeout: { ms: 5, settle: true } } });
	// @ts-expect-error settle accepts only true
	pipe<number>("e12c")({ a: { run: async (s) => 1, timeout: { ms: 5, settle: false } } });
	// @ts-expect-error the timeout object needs ms
	pipe<number>("e12d")({ a: { run: async (s) => 1, timeout: { settle: true } } });
	// @ts-expect-error version is a string
	pipe<number>("e12e", { version: 2 });
	// @ts-expect-error unknown pipe option
	pipe.sync<number>("e12f", { versio: "1" });
	const migrated = pipe<number, number>("migrated", {
		version: "2",
		migrate: {
			"1": (s) => {
				const ok: Equal<typeof s, SnapshotData> = true;
				return { ...s, version: "2" };
			},
		},
	})({ a: (s) => s.input });
	const migratedOut: Promise<number> = migrated.run(1);
	// @ts-expect-error a migration is a function
	pipe<number>("e12g", { migrate: { "1": "2" } });
	// @ts-expect-error a migration returns a snapshot
	pipe.sync<number>("e12h", { migrate: { "1": (s) => s.version } });
	// @ts-expect-error a migration is synchronous
	pipe<number>("e12i", { migrate: { "1": async (s) => s } });
	const settled = pipe<number, number>("settled", { version: "2026-11" })({
		a: { run: async (s) => s.input, timeout: { ms: 50, settle: true }, retry: { times: 1 } },
	});
	const settledOut: Promise<number> = settled.run(1);
	const whenSettled = pipe<number>("ws")({ w: { when: () => true, run: async () => 1, timeout: { ms: 5 } } });
	const syncVersioned: number = pipe.sync<number, number>("sv", { version: "1" })({ a: (s) => s.input }).run(1);
	// @ts-expect-error concurrency in pipe.sync
	pipe.sync<number>("e13")({ parallel: { a: () => 1, b: () => 2 }, concurrency: 2 });
	// @ts-expect-error retry.delay in pipe.sync
	pipe.sync<number>("e14")({ a: { run: (s) => 1, retry: { times: 2, delay: 5 } } });
	// @ts-expect-error timeout inside a strategy case in pipe.sync
	pipe.sync<string>("e14b")({ z: { strategy: (s) => s.input, cases: { a: { run: () => 1, timeout: 5 } }, otherwise: () => 2 } });
	// @ts-expect-error async case in a sync strategy
	pipe.sync<string>("e14c")({ z: { strategy: (s) => s.input, cases: { a: async () => 1 }, otherwise: () => 2 } });
	// @ts-expect-error retry.delay inside when in pipe.sync
	pipe.sync<number>("e14d")({ w: { when: () => true, run: () => 1, retry: { times: 1, delay: 3 } } });
	// @ts-expect-error async branch in a sync parallel
	pipe.sync<number>("e14e")({ parallel: { a: () => 1, b: async () => 2 } });
	// @ts-expect-error mounted pipe whose required parent does not match
	pipe<number>("e15")({ p: { pipe: enrich, from: (s) => ({ id: "", tenant: "" }) } });
	// @ts-expect-error from returns the wrong entry type
	pipe<number>("e16")({ user: () => ({ id: "", tenant: "" }) }, { p: { pipe: pay, from: (s) => s.user } });
	// @ts-expect-error encode does not accept the step output
	pipe<number>("e17")({ d: { run: (s) => new Date(), encode: (v: string) => v, decode: (x: string) => new Date(x) } });
	// @ts-expect-error decode does not give back the step output
	pipe<number>("e17b")({ d: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => String(x) } });
	pipe<number>("e18")({
		// @ts-expect-error codec does not match the step output
		d: { run: (s) => new Date(), codec: codec((v: number) => String(v), (x) => Number(x)) },
	});
	// @ts-expect-error snapshot accepts only false
	pipe<number>("e18b")({ a: { run: (s) => s.input, snapshot: true } });
	// @ts-expect-error capture accepts false or a redact function
	pipe<number>("e18c")({ a: (s) => s.input }, { b: { run: (s) => s.a, capture: true } });
	pipe<number, string>("e19")(
		{ a: (s) => s.input },
		// @ts-expect-error the last stage does not return the declared Output (the error lands on its line)
		{ b: (s) => s.a + 1 },
	);

	// ---- { when, run, ...policy } ----
	pipe<{ o: Orders; k: string }, unknown, { tenant: string }>("whenRun")(
		{ orders: (s) => s.input.o },
		{
			// s and ctx are inferred in the predicate and in run; the policy sits on the same object
			w: {
				when: (s, ctx) => s.orders.total > 0 && ctx.parent.tenant !== "",
				run: (s) => s.orders.method,
				retry: { times: 2, delay: 10 },
				timeout: 100,
			},
		},
		{ m: { when: (s) => s.w === "pix", run: { pipe: pay, from: (s) => s.orders } } },
		{ d: { when: (s) => s.input.k !== "", run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
		{
			check: (s) => {
				const notAny: IsAny<typeof s> = false;
				const w: Equal<typeof s.w, "pix" | "card" | undefined> = true;
				const m: Equal<typeof s.m, Payment | undefined> = true;
				const d: Equal<typeof s.d, Date | undefined> = true;
				return 1;
			},
		},
	);
	const whenSnap = pipe<number>("whenSnap")({
		d: { when: (s) => s.input > 0, run: (s) => new Date(), codec: codec((v: Date) => v.getTime(), (x) => new Date(x)) },
	});
	const ws = value<Snapshot<typeof whenSnap>>();
	if (ws.at === null) {
		const enc: Equal<typeof ws.state.d, number | undefined> = true;
	}
	pipe<number>("whenCase")({
		z: { strategy: (s) => (s.input > 0 ? "a" : "b"), cases: { a: { when: (s) => s.input > 1, run: (s) => s.input }, b: () => "b" } },
	});
	// @ts-expect-error then is not a key of a when (removed), with run
	pipe<number>("e20")({ w: { when: () => true, run: () => 1, then: () => 2 } });
	// @ts-expect-error then is not a key of a when (removed), alone
	pipe<number>("e20a")({ w: { when: () => true, then: () => 2 } });
	// @ts-expect-error timeout on a when in pipe.sync
	pipe.sync<number>("e20b")({ w: { when: () => true, run: () => 1, timeout: 5 } });
	// @ts-expect-error retry.delay on a when in pipe.sync
	pipe.sync<number>("e20c")({ w: { when: () => true, run: () => 1, retry: { times: 1, delay: 3 } } });
	pipe<number>("e20d")({
		// @ts-expect-error the codec of a when does not match the output of run
		w: { when: () => true, run: () => new Date(), codec: codec((v: number) => String(v), (x) => Number(x)) },
	});
	// @ts-expect-error the predicate returns a boolean
	pipe<number>("e20e")({ w: { when: (s) => s.input, run: () => 1 } });
	// @ts-expect-error run reads a step that has not run
	pipe<number>("e20f")({ w: { when: () => true, run: (s) => s.nope } });

	// ---- derived types ----
	const steps: Equal<StepsOf<P>, "user" | "profile" | "orders" | "review" | "payment" | "stamp" | "secret" | "receipt"> =
		true;
	type AtPayment = StateAt<P, "payment">;
	const at1: Equal<AtPayment["review"], Review | undefined> = true;
	const at2: Equal<AtPayment["orders"], Orders> = true;
	// @ts-expect-error payment is not yet in the state when entering payment
	type AtPaymentBad = StateAt<P, "payment">["payment"];
	type Full = StateOf<typeof enrich>;
	const full: Equal<keyof Full, "input" | "raw" | "profile"> = true;

	// PathsOf, nested levels included
	const paths: PathsOf<P>[] = [
		"user",
		"(profile+orders)",
		"profile",
		"profile/raw",
		"profile/profile",
		"orders",
		"review",
		"payment",
		"payment:pix",
		"payment:card",
		"payment:card/auth",
		"payment:card/capture",
		"stamp",
		"secret",
		"receipt",
	];
	// @ts-expect-error unknown path
	const badPath: PathsOf<P> = "nope";
	// @ts-expect-error unknown nested path
	const badPath2: PathsOf<P> = "profile/nope";
	const exactPay: Equal<PathsOf<typeof pay>, "auth" | "capture"> = true;

	// Snapshot: discriminated by at, encoded values, snapshot: false left out, plain data
	const snap = value<Snapshot<P>>();
	const data: SnapshotData = snap;
	if (snap.at === null) {
		const s1: Equal<typeof snap.state.stamp, string> = true;
		const s2: Equal<typeof snap.state.review, Review | undefined> = true;
		const nested: unknown = snap.state["profile/raw"];
		// @ts-expect-error a step with snapshot: false is not in the snapshot
		snap.state.secret;
	}
	if (snap.at === "receipt") {
		const st = snap.state;
		const e: Equal<typeof st.stamp, string> = true;
	}
	if (snap.at === "user") {
		// @ts-expect-error nothing has run yet
		snap.state.user;
	}
	if (snap.at === "profile" || snap.at === "orders") {
		const u: User = snap.state.user;
		// @ts-expect-error profile has not run
		snap.state.profile;
	}

	// run: Promise of Output; parent required only when declared; replace typed by path
	const run1: Promise<Receipt> = checkout.run({ userId: "u" }, { parent: { tenant: "t" } });
	// @ts-expect-error parent is required
	checkout.run({ userId: "u" });
	// @ts-expect-error parent has the wrong type
	enrich.run({ id: "", tenant: "" }, { parent: { nope: 1 } });
	const r1: Promise<Profile> = enrich.run({ id: "", tenant: "" }, { parent: { user: { id: "", tenant: "" } } });
	const r2: Promise<Payment> = pay.run({ method: "pix", total: 1 });
	checkout.run(
		{ userId: "u" },
		{ parent: { tenant: "t" }, replace: { "profile/raw": () => ({ n: 1, t: "" }), "payment:card/auth": () => true } },
	);
	// @ts-expect-error replace with an unknown path
	pay.run({ method: "pix", total: 1 }, { replace: { nope: () => 1 } });
	pay.run({ method: "pix", total: 1 }, { onSnapshot: async (s) => {} });

	// runFrom
	const atPayment = value<StateAt<P, "payment">>();
	checkout.runFrom("payment", atPayment, { parent: { tenant: "t" } });
	// @ts-expect-error incomplete state
	checkout.runFrom("payment", { input: { userId: "u" } }, { parent: { tenant: "t" } });
	// @ts-expect-error not a step
	checkout.runFrom("nope", atPayment, { parent: { tenant: "t" } });

	// sync
	const sp = pipe.sync<number, string>("sp2")({ a: (s) => s.input + 1 }, { b: (s) => String(s.a) });
	const v: string = sp.run(1);
	sp.run(1, { onSnapshot: (s) => {} });
	// @ts-expect-error async onSnapshot in a sync pipe
	sp.run(1, { onSnapshot: async (s) => {} });

	// ---- parallel with settle ----
	const grouped = pipe<number, { ok: boolean }>("settled")(
		{ user: (s) => findUser(String(s.input)) },
		{ parallel: { orders: fetchOrders, n: (s) => s.input }, concurrency: 2, settle: true },
		{
			out: (s) => {
				const o: Equal<typeof s.orders, { ok: true; value: Orders } | { ok: false; error: unknown }> = true;
				const n: Equal<typeof s.n, { ok: true; value: number } | { ok: false; error: unknown }> = true;
				if (s.orders.ok) {
					const total: number = s.orders.value.total;
				} else {
					const error: unknown = s.orders.error;
				}
				return { ok: s.orders.ok };
			},
		},
	);
	const groupSnap = value<Snapshot<typeof grouped>>();
	if (groupSnap.at === "out") {
		const stored: Equal<
			typeof groupSnap.state.n,
			{ ok: true; value: number } | { ok: false; error: { name: string; message: string } }
		> = true;
	}
	grouped.resume(groupSnap, { rerun: ["orders"] });
	// @ts-expect-error rerun names a path of the pipe
	grouped.resume(groupSnap, { rerun: ["nope"] });
	pipe.sync<number>("sync-settle")({ parallel: { a: (s) => s.input }, settle: true });
	// @ts-expect-error settle is true or absent
	pipe<number>("e-settle")({ parallel: { a: (s) => s.input }, settle: false });
	// @ts-expect-error the last stage of a settle group gives outcomes, not the values
	pipe<number, { a: number }>("e-settle-out")({ parallel: { a: (s) => s.input }, settle: true });
	pipe<number, { a: { ok: true; value: number } | { ok: false; error: unknown } }>("settle-out")({
		parallel: { a: (s) => s.input },
		settle: true,
	});

	// ---- undo (saga) ----
	type Charge = { id: string; amount: number };
	const chargeCard = (s: { input: number }): Promise<Charge> => Promise.resolve({ id: "c", amount: s.input });
	const refund = (c: Charge): void => {};
	const sub = pipe<number, Charge>("undo-sub")({ c: (s) => ({ id: "x", amount: s.input }) });
	pipe<number>("undo")(
		{
			charge: {
				run: chargeCard,
				undo: (c: Charge, s, ctx) => {
					const state: Equal<typeof s.input, number> = true;
					const index: number | undefined = ctx.index;
					refund(c);
				},
			},
		},
		{ declared: { run: chargeCard, undo: refund } },
		{ mounted: { pipe: sub, from: (s) => s.input, undo: (c: Charge, s) => s.charge.id } },
		{ maybe: { when: (s) => s.input > 1, run: chargeCard, undo: (c: Charge) => refund(c) } },
		{ items: { map: () => [1, 2], run: { run: (s: { input: number }) => s.input * 2, undo: (n: number, s: { input: number }) => n + s.input } } },
		{ pay: { strategy: (s) => (s.input > 0 ? "card" : "pix"), cases: { card: { run: chargeCard, undo: refund }, pix: chargeCard } } },
	);
	pipe<number>("e-undo-output")(
		// @ts-expect-error the undo does not accept the output of run
		{ charge: { run: chargeCard, undo: (c: string) => c } },
	);
	pipe<number>("e-undo-mount")(
		// @ts-expect-error the undo of a mounted pipe does not accept its output
		{ mounted: { pipe: sub, from: (s) => s.input, undo: (c: number) => c } },
	);
	pipe<number>("e-undo-item")(
		// @ts-expect-error the undo of an item does not accept the item state
		{ items: { map: () => [1], run: { run: (s: { input: number }) => s.input, undo: (n: number, s: { input: string }) => n } } },
	);
	pipe.sync<number>("e-undo-sync")(
		// @ts-expect-error an async undo in a sync pipe
		{ a: { run: (s) => s.input, undo: async (n: number) => n } },
	);
	const cancelled: Promise<{ compensated: string[]; failed: { path: string; error: unknown }[] }> = pipe<number>("c")({ a: (s) => s.input }).cancel(
		value<Snapshot<ReturnType<typeof pipe<number>>>>() as never,
	);

	// ---- map ----
	const charge = pipe<Orders, Payment, { user: User }>("charge")({ paid: (s, ctx) => ({ ok: s.input.total > 0 && ctx.parent.user.id !== "" }) });
	const mapped = pipe<{ ids: string[]; orders: Orders[] }, number>("mapped")(
		{ user: (s) => findUser(s.input.ids[0] ?? "") },
		{
			// s is inferred in map; the item is annotated in an inline run
			names: { map: (s) => s.input.ids.map((id) => ({ id, tenant: s.user.tenant })), run: (s: { input: User }) => s.input.id.length },
		},
		{ payments: { map: async (s) => s.input.orders, run: charge, concurrency: 2, settle: true } },
		{ retried: { map: (s) => s.names, run: { run: async (s: { input: number }) => s.input * 2, retry: { times: 1 } }, timeout: 100 } },
		{
			out: (s) => {
				const names: Equal<typeof s.names, number[]> = true;
				const payments: Equal<typeof s.payments, ({ ok: true; value: Payment } | { ok: false; error: unknown })[]> = true;
				const retried: Equal<typeof s.retried, number[]> = true;
				return s.names.length;
			},
		},
	);
	mapped.run(
		{ ids: [], orders: [] },
		{ replace: { "names/~": (s: { input: User }) => 1, "payments/~/paid": () => ({ ok: true }), "payments/~2/paid": () => ({ ok: false }) } },
	);
	const mappedSnap = value<Snapshot<typeof mapped>>();
	if (mappedSnap.at === "out") {
		const n: Equal<typeof mappedSnap.state.names, number[]> = true;
		const nested: unknown = mappedSnap.state["names/~3"];
	}
	mapped.resume(mappedSnap, { rerun: ["names/~1", "payments/~0/paid"] });
	pipe<number[]>("e-map-item")(
		// @ts-expect-error run does not accept the item
		{ items: { map: (s) => s.input, run: (s: { input: string }) => s.input } },
	);
	pipe<{ n: number[] }>("e-map-pipe")(
		// @ts-expect-error the pipe does not accept the item
		{ items: { map: (s) => s.input.n, run: charge } },
	);
	pipe<number>("e-map-list")(
		// @ts-expect-error map gives an array
		{ items: { map: (s) => s.input, run: (s: { input: number }) => s.input } },
	);
	pipe.sync<number[]>("e-map-sync")(
		// @ts-expect-error no concurrency in a sync pipe
		{ items: { map: (s) => s.input, run: (s: { input: number }) => s.input, concurrency: 2 } },
	);
	pipe.sync<number[]>("e-map-async")(
		// @ts-expect-error no async map in a sync pipe
		{ items: { map: async (s) => s.input, run: (s: { input: number }) => s.input } },
	);
	pipe<number[], unknown, { tenant: string }>("e-map-ctx")(
		// @ts-expect-error with a declared parent, an inline run annotates ctx too (its parent is the state around the map)
		{ items: { map: (s) => s.input, run: (s: { input: number }, ctx) => s.input } },
	);
	pipe.sync<number[], number[]>("map-sync")({ items: { map: (s) => s.input, run: (s: { input: number }) => s.input + 1 } });

	// ---- wait ----
	const approvals = pipe<{ id: string }, string>("approvals")(
		{ user: (s) => findUser(s.input.id) },
		{
			// s and ctx are inferred in data; P comes from the return of validate
			approval: { wait: { data: (s, ctx) => ({ tenant: s.user.tenant, at: ctx.path }), validate: (raw) => raw as Review, deadline: 1000 } },
		},
		{ parallel: { legal: { wait: {} }, finance: { wait: { validate: async (raw) => Number(raw) } } } },
		{
			out: (s) => {
				const approval: Equal<typeof s.approval, Review> = true;
				const legal: Equal<typeof s.legal, unknown> = true;
				const finance: Equal<typeof s.finance, number> = true;
				return s.approval.by;
			},
		},
	);
	const approvalState: Equal<StateOf<typeof approvals>["approval"], Review> = true;
	const beforeOut: Equal<StateAt<typeof approvals, "out">["finance"], number> = true;
	const approvalPaths: Equal<PathsOf<typeof approvals>, "user" | "approval" | "legal" | "finance" | `(${string})` | "out"> = true;
	const approvalSnap = value<Snapshot<typeof approvals>>();
	if (approvalSnap.at === "out") {
		const stored: Equal<typeof approvalSnap.state.approval, Review> = true;
	}
	const token: string | undefined = approvalSnap.suspended?.approval?.token;
	approvals.resume(approvalSnap, { signals: { approval: { by: "ana" }, "some-token": true } });
	const started = approvals.start({ id: "u1" });
	const startedType: Equal<
		Awaited<typeof started>["status"],
		"ok" | "suspended" | "error"
	> = true;
	started.then((outcome) => {
		if (outcome.status === "ok") {
			const output: Equal<typeof outcome.output, string> = true;
		}
		if (outcome.status === "suspended") {
			approvals.resume(outcome.snapshot, { signals: { [outcome.waits[0]?.token ?? ""]: { by: "bo" } } });
			const waitPath: string = outcome.waits[0]?.path ?? "";
		}
		if (outcome.status === "error") {
			const snap: Snapshot<typeof approvals> | undefined = outcome.snapshot;
		}
	});
	const syncWait = pipe.sync<number, number>("sync-wait")({ factor: { wait: { validate: (raw) => Number(raw) } } }, { out: (s) => s.factor * 2 });
	const syncOutcome = syncWait.start(1);
	const syncStatus: Equal<typeof syncOutcome.status, "ok" | "suspended" | "error"> = true;
	pipe<number>("e-wait-validate")(
		// @ts-expect-error validate receives unknown: it cannot demand a narrower payload
		{ w: { wait: { validate: (raw: { by: string }) => raw.by } } },
	);
	pipe<number>("e-wait-deadline")(
		// @ts-expect-error deadline is a number of ms
		{ w: { wait: { deadline: "1h" } } },
	);
	pipe<number>("e-wait-key")(
		// @ts-expect-error data reads only the state so far
		{ w: { wait: { data: (s) => s.missing } } },
	);
	pipe.sync<number>("e-wait-sync")(
		// @ts-expect-error data of a sync pipe cannot return a promise
		{ w: { wait: { data: async (s) => s.input } } },
	);
	pipe<number, string>("e-wait-output")(
		// @ts-expect-error the output of a wait is the return of validate
		{ w: { wait: { validate: (raw) => Number(raw) } } },
	);
}

test("type cases are checked by bun check", () => {
	expect(typeof typeCases).toBe("function");
});
