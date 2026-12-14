/**
 * The pipes behind the golden files. Snapshots and specs are recorded once by generate.ts and read forever
 * by golden.test.ts: whatever the engine becomes, these files must keep loading and resuming.
 *
 * Every pipe is built by a factory that takes a "faults" object, so the recording run can break a step
 * and the resuming run can fix it, without changing the structure (and therefore the snapshot version).
 */
import {
	awaitReview,
	enrich,
	fetchOrders,
	findUser,
	makeCheckout,
	pay,
	payPix,
} from "../../src/checkout.fixtures";
import { codec, pipe } from "../../src/index";
import type { Registry } from "../../src/spec";

export interface Faults {
	[step: string]: boolean;
}

export { makeCheckout };

/**
 * makeCheckout with its conditional written { when, run } instead of the deprecated { when, then }: the same
 * structure, so it must resume the checkout snapshots recorded with { when, then }.
 */
export function makeCheckoutWithRun() {
	return pipe<{ userId: string }, { id: string }>("checkout")(
		{ user: (s) => findUser(s.input.userId) },
		{
			parallel: {
				profile: { pipe: enrich, from: (s) => s.user },
				orders: fetchOrders,
			},
			concurrency: 2,
		},
		{ review: { when: (s) => s.profile.score < 50, run: awaitReview } },
		{
			payment: {
				strategy: (s) => s.orders.method,
				cases: {
					pix: payPix,
					card: {
						run: { pipe: pay, from: (s) => s.orders },
						retry: { times: 3, delay: 200 },
						timeout: 2_000,
					},
				},
			},
		},
		{ receipt: (s) => ({ id: s.user.id }) },
	);
}

/** A pipe with a codec step, a snapshot:false step, a strategy and a final step that can fail. */
export function ledger(faults: Faults = {}) {
	const stamp = codec(
		(v: Date) => v.toISOString(),
		(x: string) => new Date(x),
	);
	return pipe<{ id: string; kind: "credit" | "debit" }, string>("ledger")(
		{
			opened: {
				run: (s) => new Date(Date.UTC(2026, 0, 2) + s.input.id.length),
				encode: stamp.encode,
				decode: stamp.decode,
			},
		},
		{ token: { run: (s) => `tok-${s.input.id}`, snapshot: false } },
		{
			side: {
				strategy: (s) => s.input.kind,
				cases: {
					credit: (s) => ({ sign: 1, at: s.opened.getUTCDate() }),
					debit: (s) => ({ sign: -1, at: s.opened.getUTCDate() }),
				},
			},
		},
		{
			entry: (s): string => {
				if (faults.entry) throw new Error("ledger offline");
				return `${s.side.sign * s.side.at}:${s.input.id}`;
			},
		},
	);
}

/** A pipe whose nested pipe fails in its second step, and whose parallel has a slow branch that fails. */
export function nested(faults: Faults = {}) {
	const inner = pipe<{ n: number }, number>("inner")(
		{ double: (s) => s.input.n * 2 },
		{
			check: (s) => {
				if (faults.check) throw new Error("check failed");
				return s.double + 1;
			},
		},
	);
	return pipe<{ n: number }, { total: number }>("outer")(
		{ first: (s) => s.input.n },
		{
			parallel: {
				fast: (s) => s.first + 1,
				slow: async (s) => {
					await new Promise<void>((resolve) => setTimeout(resolve, 5));
					if (faults.slow) throw new Error("slow failed");
					return s.first + 2;
				},
			},
		},
		{ child: { pipe: inner, from: (s) => ({ n: s.fast }) } },
		{ total: (s) => ({ total: s.child + s.slow }) },
	);
}

/**
 * A map over the lines of an order (each line a nested pipe that can fail by sku), then a parallel group with
 * settle whose fraud branch can fail (0.5).
 */
export function fanout(faults: Faults = {}) {
	const line = pipe<{ sku: string; qty: number }, number>("line")(
		{ price: (s) => s.input.sku.length * 10 },
		{
			total: (s) => {
				if (faults[s.input.sku]) throw new Error(`no price for ${s.input.sku}`);
				return s.price * s.input.qty;
			},
		},
	);
	return pipe<
		{ lines: { sku: string; qty: number }[] },
		{ sum: number; checks: number }
	>("fanout")(
		{ lines: { map: (s) => s.input.lines, run: line } },
		{
			parallel: {
				stock: (s) => s.lines.length,
				fraud: () => {
					if (faults.fraud) throw new Error("fraud service down");
					return "clear";
				},
			},
			settle: true,
		},
		{
			sum: (s) => ({
				sum: s.lines.reduce((a, b) => a + b, 0),
				checks: [s.stock, s.fraud].filter((check) => check.ok).length,
			}),
		},
	);
}

export const fanoutInput = {
	lines: [
		{ sku: "a", qty: 1 },
		{ sku: "bb", qty: 2 },
		{ sku: "ccc", qty: 3 },
		{ sku: "dddd", qty: 4 },
	],
};

// ---------- 0.5: waits (snapshot format 2) ----------

type Line = { sku: string; qty: number };

/** The payload of the approval: checked by validate, so its type is the type of the step. */
function decision(raw: unknown): { by: string } {
	const by = (raw as { by?: unknown } | null)?.by;
	if (typeof by !== "string") throw new TypeError("a decision needs by");
	return { by };
}

/**
 * An approval in a parallel group next to a plain branch, then a map whose items wait for a check each: the
 * first run suspends at the approval, the resume with its signal suspends again at the items.
 */
export function approvals() {
	const line = pipe<Line, number>("approval-line")(
		{ price: (s) => s.input.qty * 10 },
		{
			check: {
				wait: {
					data: (s) => ({ sku: s.input.sku }),
					validate: (raw) => raw === true,
				},
			},
		},
		{ total: (s) => (s.check ? s.price : 0) },
	);
	return pipe<
		{ id: string; lines: Line[] },
		{ id: string; by: string; total: number; stock: number }
	>("approvals")(
		{ order: (s) => ({ id: s.input.id }) },
		{
			parallel: {
				approval: {
					wait: {
						data: (s) => ({ order: s.order.id }),
						validate: decision,
						deadline: 86_400_000,
					},
				},
				stock: (s) => s.input.lines.length,
			},
		},
		{ lines: { map: (s) => s.input.lines, run: line } },
		{
			result: (s) => ({
				id: s.order.id,
				by: s.approval.by,
				total: s.lines.reduce((a, b) => a + b, 0),
				stock: s.stock,
			}),
		},
	);
}

export const approvalsInput = {
	id: "o-1",
	lines: [
		{ sku: "a", qty: 1 },
		{ sku: "bb", qty: 2 },
	],
};

/**
 * 0.5 saga: a seat held, a card charged (stored through a codec), one ticket per passenger (a map whose items
 * have an undo), then an approval: the snapshot of the suspension is what pipe.cancel compensates. The undos
 * write to journal; faults.ship makes the step after the approval fail.
 */
export function booking(
	journal: string[] = [],
	faults: { ship?: boolean } = {},
) {
	type Charge = { id: string; at: Date };
	return pipe<{ trip: string; passengers: string[] }, string>("booking")(
		{
			seat: {
				run: (s) => `seat-${s.input.trip}`,
				undo: (seat: string) => journal.push(`release ${seat}`),
			},
		},
		{
			charge: {
				run: (s): Charge => ({ id: `ch-${s.seat}`, at: new Date(0) }),
				codec: codec(
					(c: Charge) => ({ id: c.id, at: c.at.toISOString() }),
					(x) => ({ id: x.id, at: new Date(x.at) }),
				),
				undo: (c: Charge) =>
					journal.push(`refund ${c.id} ${c.at instanceof Date}`),
			},
		},
		{
			tickets: {
				map: (s) => s.input.passengers,
				run: {
					run: (s: { input: string }) => `t-${s.input}`,
					undo: (ticket: string) => journal.push(`void ${ticket}`),
				},
			},
		},
		{ approval: { wait: { data: (s) => ({ charge: s.charge.id }) } } },
		{
			ship: (s) => {
				if (faults.ship) throw new Error("no truck");
				return `${s.tickets.join(",")} shipped`;
			},
		},
	);
}

export const bookingInput = { trip: "lis", passengers: ["ana", "bia"] };

// ---------- JSON specs ----------

export const specRegistry = (() => {
	const enrich = pipe<{ id: string }, { flagged: boolean }>("enrich")(
		{ raw: (s) => s.input.id.length },
		{ profile: (s) => ({ flagged: s.raw > 2 }) },
	);
	const pay = pipe<{ method: string }, string>("pay")(
		{ auth: (s) => `auth:${s.input.method}` },
		{ capture: (s) => `captured ${s.auth}` },
	);
	return {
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
			double: (n: number) => n * 2,
			release: () => undefined,
			attempt: (_value: unknown, ctx: { attempt: number }) => ctx.attempt,
			fail: () => {
				throw new Error("down");
			},
		},
		pipes: { enrich, pay },
		schemas: {
			// A Standard Schema written by hand: a positive number, else one issue.
			positive: {
				"~standard": {
					version: 1,
					vendor: "golden",
					validate: (value: unknown) =>
						typeof value === "number" && value > 0
							? { value }
							: { issues: [{ message: "must be a positive number" }] },
				},
			},
		},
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
})();
