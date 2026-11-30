import { pipe, codec, type StepsOf, type StateAt, type Snapshot, type StateOf } from "./prototype-variadic";
type User = { id: string; tenant: string }; type Profile = { score: number }; type Orders = { method: "pix" | "card"; total: number }; type Payment = { ok: boolean }; type Receipt = { id: string }; type Review = { by: string };
declare function findUser(id: string): Promise<User>;
declare function fetchOrders(s: { user: User }): Promise<Orders>;
declare function awaitReview(s: { user: User }): Promise<Review>;
declare function payPix(s: { orders: Orders }): Promise<Payment>;
declare function build(u: User, p: Payment): Receipt;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

const enrich = pipe<User, Profile, { user: User }>("enrich")(
	{ raw: (s, ctx) => ({ n: s.input.id.length, t: /*?*/ctx.parent.user.tenant }) },
	{ profile: (s) => ({ score: /*?*/s.raw.n }) },
);
const pay = pipe<Orders, Payment>("pay")(
	{ auth: (s) => s.input.total > 0 },
	{ capture: (s) => ({ ok: s.auth }) },
);

// ---- the checkout example, original variadic form ----
const checkout = pipe<{ userId: string }, Receipt, { tenant: string }>("checkout")(
	{ user: (s) => findUser(/*?*/s.input.userId) },
	{ parallel: { profile: { pipe: enrich, from: (s) => /*?*/s.user }, orders: fetchOrders }, concurrency: 2 },
	{ review: { when: (s, ctx) => /*?*/s.profile.score < 50 && /*?*/ctx.parent.tenant !== "", then: awaitReview } },
	{ payment: { strategy: (s) => /*?*/s.orders.method, cases: {
		pix: payPix,
		card: { run: { pipe: pay, from: (s) => /*?*/s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
	} } },
	{ stamp: { run: (s) => new Date(), encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) } },
	{ receipt: (s) => build(/*?*/s.user, /*?*/s.payment) },
);

// ---- inference cases ----
pipe<{ o: Orders; k: string }>("inf")(
	{ orders: (s) => s.input.o },
	{ w: { when: (s) => s.orders.total > 0, then: { pipe: pay, from: (s) => /*?*/s.orders } } },
	{ check: (s) => {
		const a: Equal<typeof s.w, Payment | undefined> = true;
		return /*?*/s.w;
	} },
);
pipe<{ o: Orders; k: string }>("inf2")(
	{ orders: (s) => s.input.o },
	{ z3: { strategy: (s) => s.input.k, cases: { a: () => 1 }, otherwise: (s) => /*?*/s.input.k } },
	{ check: (s) => { const a: Equal<typeof s.z3, string | number> = true; return 1; } },
);
pipe<number>("codec")(
	{ stamp: { run: (s) => new Date(), codec: codec((v: Date) => v.toISOString(), (x) => new Date(/*?*/x)) } },
	{ stamp2: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ check: (s) => /*?*/s.stamp },
);
pipe<number, unknown, { tenant: string }>("ctx")(
	{ a: (s, ctx) => /*?*/ctx.parent.tenant },
	{ b: { when: (s, ctx) => /*?*/ctx.parent.tenant === "", then: (s, ctx) => ctx.parent.tenant } },
);
const syncPay = pipe.sync<Orders, number>("sp")({ a: (s) => s.input.total });
pipe<Orders>("syncInAsync")({ a: { pipe: syncPay, from: (s) => s.input } }, { b: (s) => /*?*/s.a });
const syncWhole = pipe.sync<{ input: Orders }, number>("sw")({ a: (s) => s.input.input.total });
pipe<Orders>("syncDirect")({ a: syncWhole }, { b: (s) => /*?*/s.a });
// @ts-expect-error a pipe used directly needs an entry that accepts the whole state (use { pipe, from })
pipe<Orders>("e0")({ a: syncPay });

// ---- errors (each must be used) ----
// @ts-expect-error duplicate key
pipe<number>("e1")({ a: (s) => 1 }, { a: (s) => 2 });
// @ts-expect-error duplicate key inside parallel
pipe<number>("e2")({ a: (s) => 1 }, { parallel: { a: (s) => 2, b: (s) => 3 } });
// @ts-expect-error reserved name input
pipe<number>("e3")({ input: (s) => 1 });
// @ts-expect-error name with /
pipe<number>("e4")({ "a/b": (s) => 1 });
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
// @ts-expect-error concurrency in pipe.sync
pipe.sync<number>("e13")({ parallel: { a: () => 1, b: () => 2 }, concurrency: 2 });
// @ts-expect-error retry.delay in pipe.sync
pipe.sync<number>("e14")({ a: { run: (s) => 1, retry: { times: 2, delay: 5 } } });
// @ts-expect-error mounted pipe whose required parent does not match
pipe<number>("e15")({ p: { pipe: enrich, from: (s) => ({ id: "", tenant: "" }) } });
pipe<number>("ok15")({ user: () => ({ id: "", tenant: "" }) }, { p: { pipe: enrich, from: (s) => s.user } }, { q: (s) => s.p.score });
// @ts-expect-error from returns the wrong entry type
pipe<number>("e16")({ user: () => ({ id: "", tenant: "" }) }, { p: { pipe: pay, from: (s) => s.user } });
// @ts-expect-error encode does not accept the step output
pipe<number>("e17")({ d: { run: (s) => new Date(), encode: (v: string) => v, decode: (x: string) => new Date(x) } });
// @ts-expect-error codec does not match the step output
pipe<number>("e18")({ d: { run: (s) => new Date(), codec: codec((v: number) => String(v), (x) => Number(x)) } });
// final output differs from Output: where does the error land?
pipe<number, string>("e19")(
	{ a: (s) => s.input },
	{ b: (s) => s.a + 1 },
);

// ---- derived types ----
type P = typeof checkout;
const steps: Equal<StepsOf<P>, "user" | "profile" | "orders" | "review" | "payment" | "stamp" | "receipt"> = true;
type AtPayment = StateAt<P, "payment">;
const at1: Equal<AtPayment["review"], Review | undefined> = true;
const at2: Equal<AtPayment["orders"], Orders> = true;
// @ts-expect-error payment is not yet in the state when entering payment
type AtPaymentBad = StateAt<P, "payment">["payment"];
declare const snap: Snapshot<P>;
if (snap.at === "receipt") { const st = snap.state; const e: Equal<typeof st.stamp, string> = true; /*?*/st; }
if (snap.at === "user") {
	// @ts-expect-error nothing has run yet
	snap.state.user;
}
const run1: Promise<Receipt> = checkout.run({ userId: "u" }, { parent: { tenant: "t" } });
