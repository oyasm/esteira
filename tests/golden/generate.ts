/**
 * Records the golden files: v1 snapshots in snapshots/ and the specs in specs/ are written here once and
 * committed. Run it only when a NEW golden is wanted (bun tests/golden/generate.ts): regenerating an
 * existing file would hide a compatibility break instead of catching it. GOLDEN_ONLY=<name> writes only the files
 * whose path contains name (GOLDEN_ONLY=approval-suspended bun tests/golden/generate.ts).
 */
import { EsteiraError, failureOf } from "../../src/index";
import type { PipeSpec } from "../../src/spec";
import {
	approvals,
	approvalsInput,
	booking,
	bookingInput,
	fanout,
	fanoutInput,
	ledger,
	makeCheckout,
	nested,
} from "./pipes";

const dir = new URL("./", import.meta.url);
const only = process.env.GOLDEN_ONLY;
const save = async (path: string, value: unknown) => {
	if (only !== undefined && !path.includes(only)) return;
	await Bun.write(new URL(path, dir), `${JSON.stringify(value, null, "\t")}\n`);
};

/** Runs until it suspends and returns the snapshot of the suspension (format 2). */
async function suspendedSnapshot(run: Promise<unknown>): Promise<unknown> {
	try {
		await run;
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "suspended")
			return error.details.snapshot;
		throw error;
	}
	throw new Error("expected the run to suspend");
}

/** Runs until it throws and returns the snapshot the failure carries. */
async function failedSnapshot(run: Promise<unknown>): Promise<unknown> {
	try {
		await run;
	} catch (error) {
		const snapshot = failureOf(error)?.snapshot;
		if (snapshot) return snapshot;
		throw new Error("failure without snapshot", { cause: error });
	}
	throw new Error("expected the run to fail");
}

/** Runs to the end and keeps the snapshot taken after the step at `at`. */
async function snapshotBefore(
	at: string,
	run: (onSnapshot: (s: { at: string | null }) => void) => Promise<unknown>,
): Promise<unknown> {
	let found: unknown;
	await run((s) => {
		if (s.at === at) found ??= s;
	});
	if (!found) throw new Error(`no snapshot at ${at}`);
	return found;
}

const checkout = makeCheckout();
const checkoutInput = { userId: "u123" };

await save(
	"snapshots/nested-failure.json",
	await failedSnapshot(
		nested({ check: true }).run({ n: 3 }, { onSnapshot: () => {} }),
	),
);
await save(
	"snapshots/parallel-partial.json",
	await failedSnapshot(
		nested({ slow: true }).run({ n: 3 }, { onSnapshot: () => {} }),
	),
);
await save(
	"snapshots/codec-and-no-snapshot.json",
	await failedSnapshot(
		ledger({ entry: true }).run(
			{ id: "abc", kind: "debit" },
			{ onSnapshot: () => {} },
		),
	),
);
await save(
	"snapshots/checkout-before-payment.json",
	await snapshotBefore("payment", (onSnapshot) =>
		checkout.run(checkoutInput, { onSnapshot }),
	),
);
await save(
	"snapshots/checkout-after-strategy.json",
	await snapshotBefore("receipt", (onSnapshot) =>
		checkout.run(checkoutInput, { onSnapshot }),
	),
);
await save(
	"snapshots/checkout-nested-pay-failure.json",
	await failedSnapshot(
		checkout.run(checkoutInput, {
			onSnapshot: () => {},
			replace: {
				"payment:card/capture": () => {
					throw new Error("capture failed");
				},
			},
		} as never),
	),
);
// 0.5: a map that stopped in its third item, and a group with settle whose branch failed.
await save(
	"snapshots/map-partial.json",
	await failedSnapshot(
		fanout({ ccc: true }).run(fanoutInput, { onSnapshot: () => {} }),
	),
);
await save(
	"snapshots/settle-failed-branch.json",
	await snapshotBefore("sum", (onSnapshot) =>
		fanout({ fraud: true }).run(fanoutInput, { onSnapshot }),
	),
);
// 0.5: snapshot format 2, a run suspended at a wait in a parallel group (a sibling branch done).
await save(
	"snapshots/approval-suspended.json",
	await suspendedSnapshot(approvals().run(approvalsInput)),
);
// 0.5 saga: a run with undos suspended at its approval (what pipe.cancel compensates).
await save(
	"snapshots/booking-suspended.json",
	await suspendedSnapshot(booking().run(bookingInput)),
);
console.log("snapshots written");

// ---------- specs (what toJSON() gives, written by hand here so a change in toJSON cannot rewrite them) ----------

const checkoutSpec: PipeSpec = {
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
		{ review: { when: "$profile.flagged", run: { use: "awaitReview" } } },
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
};
const syncSpec: PipeSpec = {
	name: "doubler",
	mode: "sync",
	stages: [
		{ twice: { use: "double", from: "$input.n" } },
		{ big: { when: "$input.big", run: { value: "$twice" } } },
		{ out: { value: { twice: "$twice", big: "$big" } } },
	],
};
const fanoutSpec: PipeSpec = {
	name: "fanout-json",
	mode: "async",
	stages: [
		{
			doubled: {
				map: "$input.list",
				run: { use: "double", from: "$input" },
				concurrency: 2,
			},
		},
		{
			parallel: {
				twice: { use: "double", from: "$input.n" },
				copy: { value: "$doubled" },
			},
			settle: true,
		},
		{ out: { value: { twice: "$twice", copy: "$copy" } } },
	],
};
await save("specs/checkout.json", checkoutSpec);
await save("specs/sync-doubler.json", syncSpec);
await save("specs/fanout.json", fanoutSpec);
// 0.5 saga: undo as { use } on a use, a mounted pipe, a value and the run of a map.
const sagaSpec: PipeSpec = {
	name: "saga-json",
	mode: "async",
	stages: [
		{ hold: { use: "double", from: "$input.n", undo: { use: "release" } } },
		{
			profile: {
				pipe: "enrich",
				from: { id: "$input.id" },
				undo: { use: "release" },
			},
		},
		{
			copies: {
				map: "$input.list",
				run: { use: "double", from: "$input", undo: { use: "release" } },
			},
		},
		{
			out: {
				value: { hold: "$hold", copies: "$copies" },
				undo: { use: "release" },
			},
		},
	],
};
await save("specs/saga.json", sagaSpec);

/** 1.0: retry.until, polling until the output satisfies an expression over $output. */
const pollSpec: PipeSpec = {
	name: "poll-json",
	mode: "async",
	version: "poll-1",
	stages: [
		{
			attempt: {
				use: "attempt",
				retry: { times: 5, until: { gte: ["$output", 3] } },
			},
		},
		{ done: { value: { attempts: "$attempt", ok: { $literal: true } } } },
	],
};
await save("specs/poll.json", pollSpec);

/** 1.0: Standard Schemas at the edges, by name in registry.schemas: the input and the output of a run. */
const validatedSpec: PipeSpec = {
	name: "validated-json",
	mode: "async",
	input: "positive",
	output: "positive",
	stages: [{ twice: { use: "double", from: "$input" } }],
};
await save("specs/validated.json", validatedSpec);

/** 1.0: settle on a node, whose outcome enters the state; the run goes on and reads it. */
const collectSpec: PipeSpec = {
	name: "collect-json",
	mode: "async",
	stages: [
		{ twice: { use: "double", from: "$input", settle: true } },
		{ broken: { use: "fail", settle: true } },
		{ report: { value: { twice: "$twice.value", broken: "$broken.ok" } } },
	],
};
await save("specs/collect.json", collectSpec);

/** 1.0: a durable sleep, for ms and until a time read from the state. */
const sleepSpec: PipeSpec = {
	name: "sleep-json",
	mode: "async",
	stages: [
		{ rest: { sleep: { for: 1000 } } },
		{ due: { sleep: { until: "$input.at" } } },
		{ done: { value: { rest: "$rest", due: "$due" } } },
	],
};
await save("specs/sleep.json", sleepSpec);
console.log("specs written");
