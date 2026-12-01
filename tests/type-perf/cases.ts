/**
 * Code as users write it. Every case is valid: its cost is budgeted in type-perf.test.ts.
 */
export interface Case {
	readonly name: string;
	readonly code: string;
}

const twelveMixed = `import { pipe } from "@esteira/core";
type Orders = { method: "pix" | "card"; total: number };
const pay = pipe<Orders, { ok: boolean }>("pay")({ auth: (s) => s.input.total > 0 }, { capture: (s) => ({ ok: s.auth }) });
export const p = pipe<{ n: number; o: Orders }>("big")(
	{ s1: (s) => s.input.n + 1 },
	{ parallel: { s2: { pipe: pay, from: (s) => s.input.o }, s2b: async (s) => s.input.n }, concurrency: 2 },
	{ s3: { when: (s) => s.input.n > 0, run: { pipe: pay, from: (s) => s.input.o } } },
	{ s4: { strategy: (s) => s.input.o.method, cases: { pix: (s) => 1, card: { run: { pipe: pay, from: (s) => s.input.o }, retry: { times: 2 }, timeout: 100 } } } },
	{ s5: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s6: (s) => s.s5 },
	{ s7: (s) => s.input.n + 7 },
	{ parallel: { s8: { pipe: pay, from: (s) => s.input.o }, s8b: async (s) => s.input.n }, concurrency: 2 },
	{ s9: { when: (s) => s.input.n > 0, run: { pipe: pay, from: (s) => s.input.o } } },
	{ s10: { strategy: (s) => s.input.o.method, cases: { pix: (s) => 1, card: { run: { pipe: pay, from: (s) => s.input.o }, retry: { times: 2 }, timeout: 100 } } } },
	{ s11: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s12: (s) => s.s11 },
);
`;

const plain = (n: number) =>
	`import { pipe } from "@esteira/core";
export const p = pipe<number>("plain")(
${Array.from({ length: n }, (_, i) => `\t{ s${i + 1}: (s) => ${i === 0 ? "s.input" : `s.s${i}`} + 1 },`).join("\n")}
);
`;

const checkout = `import { pipe, type PathsOf, type Snapshot, type StateAt, type StepsOf } from "@esteira/core";
type User = { id: string; tenant: string };
type Orders = { method: "pix" | "card"; total: number };
declare function findUser(id: string): Promise<User>;
declare function fetchOrders(s: { user: User }): Promise<Orders>;
declare function awaitReview(s: { user: User }): Promise<{ by: string }>;
declare function payPix(s: { orders: Orders }): Promise<{ ok: boolean }>;
const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
	{ raw: (s, ctx) => ({ n: s.input.id.length, t: ctx.parent.user.tenant }) },
	{ profile: (s) => ({ score: s.raw.n }) },
);
const pay = pipe<Orders, { ok: boolean }>("pay")({ auth: (s) => s.input.total > 0 }, { capture: (s) => ({ ok: s.auth }) });
export const checkout = pipe<{ userId: string }, { id: string }>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{ parallel: { profile: { pipe: enrich, from: (s) => s.user }, orders: fetchOrders }, concurrency: 2 },
	{ review: { when: (s) => s.profile.score < 50, run: awaitReview } },
	{ payment: { strategy: (s) => s.orders.method, cases: {
		pix: payPix,
		card: { run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
	} } },
	{ stamp: { run: (s) => new Date(), encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) } },
	{ receipt: (s) => ({ id: s.user.id }) },
);
type P = typeof checkout;
export const steps: StepsOf<P>[] = ["user", "payment"];
export const paths: PathsOf<P>[] = ["profile/raw", "payment:card/auth"];
declare const snap: Snapshot<P>;
export const stamp = snap.at === null ? snap.state.stamp : undefined;
declare const at: StateAt<P, "payment">;
export const run = checkout.runFrom("payment", at, { replace: { "profile/raw": () => ({ n: 1, t: "" }) } });
`;

// Twelve mixed stages, then twelve more in one .pipe(...) call.
const twentyFourChained = `import { pipe } from "@esteira/core";
type Orders = { method: "pix" | "card"; total: number };
const pay = pipe<Orders, { ok: boolean }>("pay")({ auth: (s) => s.input.total > 0 }, { capture: (s) => ({ ok: s.auth }) });
export const p = pipe<{ n: number; o: Orders }>("big")(
	{ s1: (s) => s.input.n + 1 },
	{ parallel: { s2: { pipe: pay, from: (s) => s.input.o }, s2b: async (s) => s.input.n }, concurrency: 2 },
	{ s3: { when: (s) => s.input.n > 0, run: { pipe: pay, from: (s) => s.input.o } } },
	{ s4: { strategy: (s) => s.input.o.method, cases: { pix: (s) => 1, card: { run: { pipe: pay, from: (s) => s.input.o }, retry: { times: 2 }, timeout: 100 } } } },
	{ s5: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s6: (s) => s.s5 },
	{ s7: (s) => s.input.n + 7 },
	{ parallel: { s8: { pipe: pay, from: (s) => s.input.o }, s8b: async (s) => s.input.n }, concurrency: 2 },
	{ s9: { when: (s) => s.input.n > 0, run: { pipe: pay, from: (s) => s.input.o } } },
	{ s10: { strategy: (s) => s.input.o.method, cases: { pix: (s) => 1, card: { run: { pipe: pay, from: (s) => s.input.o }, retry: { times: 2 }, timeout: 100 } } } },
	{ s11: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s12: (s) => s.s11 },
).pipe(
	{ s13: (s) => s.input.n + 1 },
	{ parallel: { s14: { pipe: pay, from: (s) => s.input.o }, s14b: async (s) => s.input.n }, concurrency: 2 },
	{ s15: { when: (s) => s.input.n > 0, run: { pipe: pay, from: (s) => s.input.o } } },
	{ s16: { strategy: (s) => s.input.o.method, cases: { pix: (s) => 1, card: { run: { pipe: pay, from: (s) => s.input.o }, retry: { times: 2 }, timeout: 100 } } } },
	{ s17: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s18: (s) => s.s17 },
	{ s19: (s) => s.input.n + 7 },
	{ parallel: { s20: { pipe: pay, from: (s) => s.input.o }, s20b: async (s) => s.input.n }, concurrency: 2 },
	{ s21: { when: (s) => s.input.n > 0, run: { pipe: pay, from: (s) => s.input.o } } },
	{ s22: { strategy: (s) => s.input.o.method, cases: { pix: (s) => 1, card: { run: { pipe: pay, from: (s) => s.input.o }, retry: { times: 2 }, timeout: 100 } } } },
	{ s23: { run: (s) => new Date(), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s24: (s) => s.s23 },
);
`;

const plainChained = (calls: number) => {
	const call = (c: number) =>
		Array.from({ length: 12 }, (_, i) => {
			const n = c * 12 + i + 1;
			return `\t{ s${n}: (s) => ${n === 1 ? "s.input" : `s.s${n - 1}`} + 1 },`;
		}).join("\n");
	const rest = Array.from(
		{ length: calls - 1 },
		(_, c) => `).pipe(\n${call(c + 1)}\n`,
	).join("");
	return `import { pipe } from "@esteira/core";
export const p = pipe<number>("plain")(
${call(0)}
${rest});
`;
};

// The checkout split in two calls, with what users do with a chained pipe: derived types, satisfies, mounting it.
const chainedCheckout = `import { pipe, type PathsOf, type Pipe, type Snapshot, type StateAt, type StepsOf } from "@esteira/core";
type User = { id: string; tenant: string };
type Orders = { method: "pix" | "card"; total: number };
declare function findUser(id: string): Promise<User>;
declare function fetchOrders(s: { user: User }): Promise<Orders>;
declare function awaitReview(s: { user: User }): Promise<{ by: string }>;
declare function payPix(s: { orders: Orders }): Promise<{ ok: boolean }>;
const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
	{ raw: (s, ctx) => ({ n: s.input.id.length, t: ctx.parent.user.tenant }) },
	{ profile: (s) => ({ score: s.raw.n }) },
);
const pay = pipe<Orders, { ok: boolean }>("pay")({ auth: (s) => s.input.total > 0 }, { capture: (s) => ({ ok: s.auth }) });
const order = pipe<{ userId: string }>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{ parallel: { profile: { pipe: enrich, from: (s) => s.user }, orders: fetchOrders }, concurrency: 2 },
	{ review: { when: (s) => s.profile.score < 50, run: awaitReview } },
);
export const checkout = order.pipe(
	{ payment: { strategy: (s) => s.orders.method, cases: {
		pix: payPix,
		card: { run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
	} } },
	{ stamp: { run: (s) => new Date(), encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) } },
	{ receipt: (s) => ({ id: s.user.id }) },
) satisfies Pipe<{ userId: string }, { id: string }>;
type P = typeof checkout;
export const steps: StepsOf<P>[] = ["user", "payment"];
export const paths: PathsOf<P>[] = ["profile/raw", "payment:card/auth"];
declare const snap: Snapshot<P>;
export const stamp = snap.at === null ? snap.state.stamp : undefined;
declare const at: StateAt<P, "payment">;
export const run = checkout.runFrom("payment", at, { replace: { "profile/raw": () => ({ n: 1, t: "" }) } });
export const outer = pipe<{ userId: string }>("outer")({ c: { pipe: checkout, from: (s) => s.input } }, { d: { run: { pipe: checkout, from: (s) => s.input }, retry: { times: 1 } } });
`;

// A group of four branches with needs and settle (docs/plans/prova-needs): annotated states, an ancestor reached
// through another (deploy sees build through test), and a stage after the group that reads the outcomes.
const parallelNeeds = `import { pipe } from "@esteira/core";
type Repo = { url: string };
type Build = { id: number };
type Report = { passed: number };
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
declare function buildApp(s: { input: Repo }): Promise<Build>;
declare function runLint(s: { input: Repo }): Promise<boolean>;
declare function runTests(b: Build): Promise<Report>;
declare function ship(b: Build, r: Report): Promise<string>;
export const ci = pipe<Repo>("ci")(
	{
		parallel: {
			build: buildApp,
			lint: runLint,
			test: (s: { input: Repo; build: Outcome<Build> }) => (s.build.ok ? runTests(s.build.value) : { passed: 0 }),
			deploy: (s: { build: Outcome<Build>; test: Outcome<Report>; lint: Outcome<boolean> }) =>
				s.build.ok && s.test.ok && s.lint.ok ? ship(s.build.value, s.test.value) : "held",
		},
		needs: { test: ["build"], deploy: ["test", "lint"] },
		concurrency: 2,
		settle: true,
	},
	{ report: (s) => (s.deploy.ok ? s.deploy.value : String(s.test.ok)) },
);
`;

export const cases: readonly Case[] = [
	{ name: "one stage", code: plain(1) },
	{ name: "twelve stages plain", code: plain(12) },
	{ name: "twelve stages mixed", code: twelveMixed },
	{ name: "checkout", code: checkout },
	{ name: "twenty-four chained mixed", code: twentyFourChained },
	{ name: "thirty-six chained plain", code: plainChained(3) },
	{ name: "chained checkout types", code: chainedCheckout },
	{ name: "parallel with needs", code: parallelNeeds },
];
