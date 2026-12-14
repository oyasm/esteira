/**
 * Golden files: v1 snapshots, format 2 snapshots (0.5: waits) and JSON specs recorded by generate.ts. Each snapshot must still parse, resume
 * and give the recorded output with the recorded statuses; each spec must still load, run and serialize
 * back to itself. A refactor that breaks one of these breaks files that users already stored.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { EsteiraError, type PipeEvent } from "../../src/index";
import { fromJSON } from "../../src/spec/index";
import type { NodeStatus } from "../../src/types";
import {
	approvals,
	booking,
	fanout,
	ledger,
	makeCheckout,
	makeCheckoutWithRun,
	nested,
	specRegistry,
} from "./pipes";

/** A spec as toJSON writes it: the recorded files predate "format" (1.0), which toJSON adds. */
const written = (spec: unknown): never =>
	({ format: "esteira-spec/1", ...(spec as object) }) as never;

const read = async (path: string): Promise<unknown> =>
	JSON.parse(await Bun.file(new URL(path, import.meta.url)).text());

interface ResumableCase {
	file: string;
	/** The pipe as it is after the fix: same structure, no fault. */
	make: () => { resume(snapshot: never, options?: never): Promise<unknown> };
	output: unknown;
	/** The final status of every node the resume reported (restored: read from the snapshot; ok: ran again). */
	statuses: Record<string, NodeStatus>;
}

const resumable: ResumableCase[] = [
	{
		// A failure in the second step of a nested pipe: the first step of the nested pipe is restored.
		file: "nested-failure",
		make: () => nested(),
		output: { total: 14 },
		statuses: {
			first: "restored",
			fast: "restored",
			slow: "restored",
			"(fast+slow)": "ok",
			"child/double": "restored",
			"child/check": "ok",
			child: "ok",
			total: "ok",
		},
	},
	{
		// A parallel with one branch finished (fast) and the other not (slow): only slow runs again.
		file: "parallel-partial",
		make: () => nested(),
		output: { total: 14 },
		statuses: {
			first: "restored",
			fast: "restored",
			slow: "ok",
			"(fast+slow)": "ok",
			"child/double": "ok",
			"child/check": "ok",
			child: "ok",
			total: "ok",
		},
	},
	{
		// A codec step (restored through decode) and a snapshot:false step (absent from the snapshot, runs again).
		file: "codec-and-no-snapshot",
		make: () => ledger(),
		output: "-2:abc",
		statuses: {
			opened: "restored",
			token: "ok",
			side: "restored",
			entry: "ok",
		},
	},
	{
		// Taken before the strategy: the unchosen case is skipped, the chosen one runs.
		file: "checkout-before-payment",
		make: () => makeCheckout(),
		output: { id: "u123" },
		statuses: {
			user: "restored",
			profile: "restored",
			orders: "restored",
			"(profile+orders)": "ok",
			review: "restored",
			"payment:pix": "skipped",
			"payment:card/auth": "ok",
			"payment:card/capture": "ok",
			"payment:card": "ok",
			payment: "ok",
			receipt: "ok",
		},
	},
	{
		// Taken after the strategy chose "card": the choice is restored, not decided again.
		file: "checkout-after-strategy",
		make: () => makeCheckout(),
		output: { id: "u123" },
		statuses: {
			user: "restored",
			profile: "restored",
			orders: "restored",
			"(profile+orders)": "ok",
			review: "restored",
			payment: "restored",
			receipt: "ok",
		},
	},
	{
		// The nested pay pipe failed at capture, after auth: auth is restored inside the chosen case.
		file: "checkout-nested-pay-failure",
		make: () => makeCheckout(),
		output: { id: "u123" },
		statuses: {
			user: "restored",
			profile: "restored",
			orders: "restored",
			"(profile+orders)": "ok",
			review: "restored",
			"payment:pix": "skipped",
			"payment:card/auth": "restored",
			"payment:card/capture": "ok",
			"payment:card": "ok",
			payment: "ok",
			receipt: "ok",
		},
	},
	{
		// 0.5: a map stopped in its third item, inside the nested pipe of the item: done items and the done
		// step of the third item are restored, the rest runs.
		file: "map-partial",
		make: () => fanout(),
		output: { sum: 300, checks: 2 },
		statuses: {
			"lines/~0": "restored",
			"lines/~1": "restored",
			"lines/~2/price": "restored",
			"lines/~2/total": "ok",
			"lines/~2": "ok",
			"lines/~3/price": "ok",
			"lines/~3/total": "ok",
			"lines/~3": "ok",
			lines: "ok",
			stock: "ok",
			fraud: "ok",
			"(stock+fraud)": "ok",
			sum: "ok",
		},
	},
	{
		// 0.5: a group with settle whose fraud branch failed: the failure is restored as stored, not run again.
		file: "settle-failed-branch",
		make: () => fanout(),
		output: { sum: 300, checks: 1 },
		statuses: {
			lines: "restored",
			stock: "restored",
			fraud: "restored",
			"(stock+fraud)": "ok",
			sum: "ok",
		},
	},
];

/** Format 2 snapshots of suspended runs (resumed in their own describe below). */
const suspended = ["approval-suspended", "booking-suspended"];

describe("snapshots v1", () => {
	test("every snapshot file has a case, and every case a file", () => {
		const files = readdirSync(new URL("snapshots/", import.meta.url))
			.filter((name) => name.endsWith(".json"))
			.map((name) => name.replace(/\.json$/, ""))
			.sort();
		expect(files).toEqual(
			[...resumable.map((c) => c.file), ...suspended].sort(),
		);
	});

	for (const golden of resumable) {
		test(`${golden.file} resumes with the recorded output and statuses`, async () => {
			const snapshot = await read(`snapshots/${golden.file}.json`);
			const ended: [string, NodeStatus][] = [];
			const observer = (event: PipeEvent) => {
				if (event.type === "node:end") ended.push([event.path, event.status]);
			};
			const output = await golden.make().resume(
				snapshot as never,
				{
					observers: [observer],
				} as never,
			);
			expect(output).toEqual(golden.output);
			expect(Object.fromEntries(ended)).toEqual(golden.statuses);
		});
	}

	// The checkout snapshots were recorded with { when, then }: the same pipe written { when, run } resumes them.
	for (const golden of resumable.filter((c) => c.file.startsWith("checkout"))) {
		test(`${golden.file} resumes in the same pipe written with { when, run }`, async () => {
			const snapshot = await read(`snapshots/${golden.file}.json`);
			const ended: [string, NodeStatus][] = [];
			const observer = (event: PipeEvent) => {
				if (event.type === "node:end") ended.push([event.path, event.status]);
			};
			const output = await makeCheckoutWithRun().resume(snapshot as never, {
				observers: [observer],
			});
			expect(output).toEqual(golden.output as { id: string });
			expect(Object.fromEntries(ended)).toEqual(golden.statuses);
		});
	}

	test("a snapshot with a failed step rejects when the fault is still there", async () => {
		const snapshot = await read("snapshots/codec-and-no-snapshot.json");
		await expect(
			ledger({ entry: true }).resume(snapshot as never),
		).rejects.toThrow("ledger offline");
	});
});

describe("snapshots v2 (suspended runs)", () => {
	const suspension = async (run: Promise<unknown>) => {
		try {
			await run;
		} catch (error) {
			if (error instanceof EsteiraError && error.code === "suspended")
				return error.details;
			throw error;
		}
		throw new Error("expected a suspension");
	};

	test("approval-suspended answers its wait by token, suspends again at the items, then finishes", async () => {
		const snapshot = (await read("snapshots/approval-suspended.json")) as {
			suspended: { approval: { token: string } };
		};
		const ended: [string, NodeStatus][] = [];
		const observer = (event: PipeEvent) => {
			if (event.type === "node:end") ended.push([event.path, event.status]);
		};
		const flow = approvals();
		const second = await suspension(
			flow.resume(snapshot as never, {
				signals: { [snapshot.suspended.approval.token]: { by: "ana" } },
				observers: [observer],
			}),
		);
		expect(Object.fromEntries(ended)).toEqual({
			order: "restored",
			stock: "restored",
			approval: "ok",
			"(approval+stock)": "ok",
			"lines/~0/price": "ok",
			"lines/~0/check": "suspended",
			"lines/~0": "suspended",
			"lines/~1/price": "ok",
			"lines/~1/check": "suspended",
			"lines/~1": "suspended",
			lines: "suspended",
		});
		expect(second.waits.map((w) => [w.path, w.data])).toEqual([
			["lines/~0/check", { sku: "a" }],
			["lines/~1/check", { sku: "bb" }],
		]);
		expect(
			await flow.resume(second.snapshot as never, {
				signals: { "lines/~0/check": true, "lines/~1/check": false },
			}),
		).toEqual({ id: "o-1", by: "ana", total: 10, stock: 2 });
	});

	test("booking-suspended is compensated by cancel, last completed first, the charge decoded", async () => {
		const snapshot = await read("snapshots/booking-suspended.json");
		const journal: string[] = [];
		const result = await booking(journal).cancel(snapshot as never);
		expect(result).toEqual({
			compensated: ["tickets/~1", "tickets/~0", "charge", "seat"],
			failed: [],
		});
		expect(journal).toEqual([
			"void t-bia",
			"void t-ana",
			"refund ch-seat-lis true",
			"release seat-lis",
		]);
	});
	test("booking-suspended resumed with its signal compensates the restored nodes when a later step fails", async () => {
		const snapshot = await read("snapshots/booking-suspended.json");
		const journal: string[] = [];
		const error = await booking(journal, { ship: true })
			.resume(snapshot as never, { signals: { approval: true } })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Error);
		expect(journal).toEqual([
			"void t-bia",
			"void t-ana",
			"refund ch-seat-lis true",
			"release seat-lis",
		]);
		expect(
			await booking().resume(snapshot as never, {
				signals: { approval: true },
			}),
		).toBe("t-ana,t-bia shipped");
	});
	test("approval-suspended without its signal suspends again with the recorded token and deadline", async () => {
		const snapshot = (await read("snapshots/approval-suspended.json")) as {
			suspended: Record<string, unknown>;
		};
		const again = await suspension(approvals().resume(snapshot as never));
		expect(again.snapshot.suspended).toEqual(snapshot.suspended as never);
	});
});

describe("specs", () => {
	const specs: { file: string; input: unknown; output: unknown }[] = [
		{
			file: "checkout",
			input: { userId: "card" },
			output: { id: "r-card", user: "card", note: "$not-a-path" },
		},
		{
			file: "sync-doubler",
			input: { n: 4, big: true },
			output: { twice: 8, big: 8 },
		},
		{
			file: "saga",
			input: { n: 2, id: "abc", list: [1, 2] },
			output: { hold: 4, copies: [2, 4] },
		},
		{
			file: "poll",
			input: null,
			output: { attempts: 3, ok: true },
		},
		{
			file: "validated",
			input: 4,
			output: 8,
		},
		{
			file: "collect",
			input: 2,
			output: { twice: 4, broken: false },
		},
		{
			file: "fanout",
			input: { list: [1, 2, 3], n: 5 },
			output: {
				twice: { ok: true, value: 10 },
				copy: { ok: true, value: [2, 4, 6] },
			},
		},
	];

	test("every spec file has a case", () => {
		const files = readdirSync(new URL("specs/", import.meta.url))
			.filter((name) => name.endsWith(".json"))
			.map((name) => name.replace(/\.json$/, ""))
			.sort();
		// sleep suspends, so it has a test of its own below.
		expect(files).toEqual([...specs.map((s) => s.file), "sleep"].sort());
	});

	for (const golden of specs) {
		test(`${golden.file} loads, runs and serializes back to the same spec`, async () => {
			const spec = await read(`specs/${golden.file}.json`);
			const loaded = fromJSON(spec as never, specRegistry as never);
			expect(await loaded.run(golden.input as never)).toEqual(golden.output);
			expect(loaded.toJSON()).toEqual(written(spec));
		});
	}

	test("sleep suspends until its time, then completes on a resume", async () => {
		const spec = await read("specs/sleep.json");
		const loaded = fromJSON(spec as never, specRegistry as never);
		expect(loaded.toJSON()).toEqual(written(spec));
		let now = 0;
		const clock = { now: () => now, sleep: async () => undefined };
		const first = await loaded.start({ at: 5000 } as never, { clock } as never);
		if (first.status !== "suspended") throw new Error("expected a suspension");
		expect(first.waits.map((w) => w.until)).toEqual([1000]);
		now = 1000;
		const again = (await Promise.resolve(
			loaded.resume(first.snapshot as never, { clock } as never),
		).catch((e: unknown) => e)) as EsteiraError<"suspended">;
		expect(again.details.waits.map((w) => w.until)).toEqual([5000]);
		now = 5000;
		expect(
			await loaded.resume(again.details.snapshot as never, { clock } as never),
		).toEqual({ rest: 1000, due: 5000 });
	});

	test("the checkout spec takes the other case of the strategy", async () => {
		const spec = await read("specs/checkout.json");
		const loaded = fromJSON(spec as never, specRegistry as never);
		expect(await loaded.run({ userId: "pix" } as never)).toEqual({
			id: "r-pix",
			user: "pix",
			note: "$not-a-path",
		});
	});
});
