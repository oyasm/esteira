/**
 * Reusable contract suites for the durable ports: run them against your own RunStore or Scheduler (Postgres,
 * SQLite, a queue) and the same cases the in-memory references pass must pass for it. They need no test
 * runner of their own: they register cases with the describe, test and expect they are given (the globals of
 * bun:test, vitest and jest by default). Layer: testing.
 */
import type { RunRecord, RunStore } from "../durable/ports";
import type { ManualScheduler } from "./manual-scheduler";

/** The runner a contract suite registers its cases with: describe, test and expect of bun:test, vitest or jest. */
export interface ContractApi {
	/** Groups cases. */
	describe(name: string, body: () => void): void;
	/** Registers one case. */
	test(name: string, body: () => unknown): void;
	/** Starts an assertion; only toBe, toEqual, toBeUndefined and toHaveLength are used. */
	expect(value: unknown): {
		toBe(expected: unknown): void;
		toEqual(expected: unknown): void;
		toBeUndefined(): void;
		toHaveLength(length: number): void;
	};
}

/** The runner of the test file: describe, test and expect as globals (bun:test, vitest with globals, jest). */
function globalApi(): ContractApi {
	const g = globalThis as unknown as Partial<ContractApi>;
	if (!g.describe || !g.test || !g.expect)
		throw new TypeError(
			"@esteira/core/testing: pass { describe, test, expect } to the contract suite; this runner has no globals",
		);
	return { describe: g.describe, test: g.test, expect: g.expect };
}

function record(runId: string, extra: Partial<RunRecord> = {}): RunRecord {
	return {
		runId,
		pipe: "p",
		version: "1:x",
		status: "running",
		input: { n: 1 },
		waits: [],
		revision: 0,
		createdAt: 1,
		updatedAt: 1,
		...extra,
	};
}

/**
 * Checks a RunStore against the rules the durable engine relies on: create and get, the idempotency key,
 * compare-and-set (two concurrent updates: exactly one wins), findWait, pagination of list and defensive
 * copies. `make` gives a fresh, empty store for each case.
 * @param make Builds an empty store.
 * @param api The runner's { describe, test, expect }; omit it to use the globals.
 * @example
 * // bun:test
 * import { describe, expect, test } from "bun:test";
 * runStoreContract(() => new PostgresStore(pool), { describe, test, expect });
 * // vitest or jest with globals
 * runStoreContract(() => new PostgresStore(pool));
 */
export function runStoreContract(
	make: () => RunStore,
	api: ContractApi = globalApi(),
): void {
	const { describe, test, expect } = api;
	describe("RunStore contract", () => {
		createAndGet(make, test, expect);
		idempotency(make, test, expect);
		compareAndSet(make, test, expect);
		waitsAndPages(make, test, expect);
	});
}

type Test = ContractApi["test"];
type Expect = ContractApi["expect"];

function createAndGet(make: () => RunStore, test: Test, expect: Expect) {
	test("create stores revision 0 and get gives it back; unknown ids are undefined", async () => {
		const store = make();
		const made = await store.create(record("a"));
		expect(made.created).toBe(true);
		expect(await store.get("a")).toEqual(record("a"));
		expect(await store.get("nope")).toBeUndefined();
	});
	test("create with an existing runId writes nothing and gives the existing run", async () => {
		const store = make();
		await store.create(record("a"));
		const again = await store.create(record("a", { input: "other" }));
		expect(again.created).toBe(false);
		expect(again.record).toEqual(record("a"));
	});
	test("get gives copies and the store keeps a copy of what it was given", async () => {
		const store = make();
		const given = record("a");
		await store.create(given);
		given.input = "changed after create";
		const read = await store.get("a");
		(read as RunRecord).input = "changed after get";
		expect(await store.get("a")).toEqual(record("a"));
	});
}

function idempotency(make: () => RunStore, test: Test, expect: Expect) {
	test("an idempotencyKey is unique in the whole store", async () => {
		const store = make();
		await store.create(record("a", { idempotencyKey: "k" }));
		const second = await store.create(record("b", { idempotencyKey: "k" }));
		expect(second.created).toBe(false);
		expect(second.record.runId).toBe("a");
		expect(await store.get("b")).toBeUndefined();
		const other = await store.create(record("c", { idempotencyKey: "k2" }));
		expect(other.created).toBe(true);
	});
	test("concurrent creates with one key: exactly one wins", async () => {
		const store = make();
		const made = await Promise.all([
			store.create(record("a", { idempotencyKey: "k" })),
			store.create(record("b", { idempotencyKey: "k" })),
		]);
		expect(made.filter((m) => m.created)).toHaveLength(1);
		expect(made[0]?.record.runId).toBe(made[1]?.record.runId);
	});
}

function compareAndSet(make: () => RunStore, test: Test, expect: Expect) {
	test("update writes only over the expected revision", async () => {
		const store = make();
		await store.create(record("a"));
		const next = record("a", { status: "ok", revision: 1, output: 2 });
		expect(await store.update(next, 0)).toBe(true);
		expect(await store.get("a")).toEqual(next);
		expect(await store.update(record("a", { revision: 2 }), 0)).toBe(false);
		expect(await store.get("a")).toEqual(next);
	});
	test("update of a run that does not exist is false", async () => {
		expect(await make().update(record("ghost", { revision: 1 }), 0)).toBe(
			false,
		);
	});
	test("two concurrent updates of one revision: exactly one wins", async () => {
		const store = make();
		await store.create(record("a"));
		const wins = await Promise.all([
			store.update(record("a", { status: "ok", revision: 1 }), 0),
			store.update(record("a", { status: "error", revision: 1 }), 0),
		]);
		expect(wins.filter(Boolean)).toHaveLength(1);
		const kept = await store.get("a");
		expect(kept?.status).toBe(wins[0] ? "ok" : "error");
	});
}

function waitsAndPages(make: () => RunStore, test: Test, expect: Expect) {
	test("findWait only gives suspended runs that wait for the token", async () => {
		const store = make();
		const waits = [{ path: "w", token: "t1" }];
		await store.create(record("a", { status: "suspended", waits }));
		await store.create(
			record("b", { status: "running", waits: [{ path: "w", token: "t2" }] }),
		);
		expect((await store.findWait("t1"))?.runId).toBe("a");
		expect(await store.findWait("t2")).toBeUndefined();
		expect(await store.findWait("nope")).toBeUndefined();
		await store.update(record("a", { status: "ok", revision: 1, waits }), 0);
		expect(await store.findWait("t1")).toBeUndefined();
	});
	test("list pages in creation order with an opaque cursor and filters", async () => {
		const store = make();
		for (const id of ["a", "b", "c", "d", "e"])
			await store.create(record(id, { pipe: id < "d" ? "p" : "q" }));
		const first = await store.list({ limit: 2 });
		expect(first.runs.map((r) => r.runId)).toEqual(["a", "b"]);
		const second = await store.list({ limit: 2, cursor: first.cursor });
		expect(second.runs.map((r) => r.runId)).toEqual(["c", "d"]);
		const last = await store.list({ limit: 2, cursor: second.cursor });
		expect(last.runs.map((r) => r.runId)).toEqual(["e"]);
		expect(last.cursor).toBeUndefined();
		const onlyQ = await store.list({ pipe: "q" });
		expect(onlyQ.runs.map((r) => r.runId)).toEqual(["d", "e"]);
		expect((await store.list({ status: "ok" })).runs).toHaveLength(0);
	});
}

/**
 * Checks a Scheduler that can also say what is due (the ManualScheduler shape: `schedule`, `cancel` and
 * `due(now)`): distinct ids, jobs due only at their time, cancel dropping a job (and an unknown id being no
 * error). `make` gives a fresh scheduler for each case.
 * @param make Builds an empty scheduler.
 * @param api The runner's { describe, test, expect }; omit it to use the globals.
 * @example
 * import { describe, expect, test } from "bun:test";
 * schedulerContract(() => manualScheduler(), { describe, test, expect });
 */
export function schedulerContract(
	make: () => Pick<ManualScheduler, "schedule" | "cancel" | "due">,
	api: ContractApi = globalApi(),
): void {
	const { describe, test, expect } = api;
	describe("Scheduler contract", () => {
		test("schedule gives distinct ids and a job is due only from its time", async () => {
			const scheduler = make();
			const a = await scheduler.schedule({
				at: 10,
				runId: "a",
				reason: "deadline",
			});
			const b = await scheduler.schedule({
				at: 20,
				runId: "b",
				reason: "retry",
			});
			expect(a === b).toBe(false);
			expect(scheduler.due(9)).toHaveLength(0);
			expect(scheduler.due(10).map((j) => j.runId)).toEqual(["a"]);
			expect(scheduler.due(20).map((j) => j.runId)).toEqual(["a", "b"]);
		});
		test("cancel drops a job that has not fired; an unknown id is not an error", async () => {
			const scheduler = make();
			const id = await scheduler.schedule({
				at: 1,
				runId: "a",
				reason: "resume",
			});
			await scheduler.cancel(id);
			await scheduler.cancel(id);
			await scheduler.cancel("unknown");
			expect(scheduler.due(100)).toHaveLength(0);
		});
		test("asking what is due does not consume it, and jobs are copies", async () => {
			const scheduler = make();
			await scheduler.schedule({ at: 1, runId: "a", reason: "deadline" });
			const first = scheduler.due(5);
			(first[0] as { runId: string }).runId = "changed";
			expect(scheduler.due(5).map((j) => j.runId)).toEqual(["a"]);
		});
	});
}
