import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError } from "../domain/errors";
import { manualClock } from "../exec/clock";
import { createEngine } from "./engine";
import type {
	EventStore,
	Job,
	RunEvent,
	RunRecord,
	RunStore,
	Scheduler,
	Trigger,
} from "./ports";

// Minimal fakes of the ports, kept here on purpose: the reference implementations live in esteira/testing.
// Every record crosses the port as JSON, as a real store would carry it.
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function fakeStore(): RunStore & { runs: Map<string, RunRecord> } {
	const runs = new Map<string, RunRecord>();
	return {
		runs,
		async create(record) {
			await undefined;
			const existing =
				runs.get(record.runId) ??
				[...runs.values()].find(
					(r) =>
						record.idempotencyKey !== undefined &&
						r.idempotencyKey === record.idempotencyKey,
				);
			if (existing) return { created: false, record: copy(existing) };
			runs.set(record.runId, copy(record));
			return { created: true, record: copy(record) };
		},
		async get(runId) {
			await undefined;
			const found = runs.get(runId);
			return found && copy(found);
		},
		async update(record, expected) {
			await undefined;
			if (runs.get(record.runId)?.revision !== expected) return false;
			runs.set(record.runId, copy(record));
			return true;
		},
		async findWait(token) {
			await undefined;
			const found = [...runs.values()].find(
				(r) =>
					r.status === "suspended" && r.waits.some((w) => w.token === token),
			);
			return found && copy(found);
		},
		async list({ pipe, status, cursor, limit = 50 }) {
			const all = [...runs.values()].filter(
				(r) =>
					(pipe === undefined || r.pipe === pipe) &&
					(status === undefined || r.status === status),
			);
			const from = Number(cursor ?? 0);
			const page = all.slice(from, from + limit).map(copy);
			return from + limit < all.length
				? { runs: page, cursor: String(from + limit) }
				: { runs: page };
		},
	};
}

function fakeEvents(): EventStore {
	const byRun = new Map<string, RunEvent[]>();
	return {
		async append(runId, events) {
			byRun.set(runId, [...(byRun.get(runId) ?? []), ...copy(events)]);
		},
		async read(runId, after = 0) {
			return copy((byRun.get(runId) ?? []).slice(after));
		},
	};
}

function fakeScheduler(): Scheduler & { jobs: Job[] } {
	const jobs: Job[] = [];
	return {
		jobs,
		async schedule(job) {
			jobs.push(job);
			return String(jobs.length);
		},
		async cancel() {},
	};
}

type Decision = { approved: boolean };

function setup() {
	const effects: string[] = [];
	const clock = manualClock(1000);
	const store = fakeStore();
	const events = fakeEvents();
	const scheduler = fakeScheduler();
	const simple = pipe<number, number>("simple")(
		{ double: (s) => s.input * 2 },
		{ plus: (s) => s.double + 1 },
	);
	const refunds = pipe<{ orderId: string }, string>("refunds")(
		{
			hold: {
				run: (s) => {
					effects.push(`hold ${s.input.orderId}`);
					return { id: `h-${s.input.orderId}` };
				},
				undo: (held: { id: string }) => {
					effects.push(`release ${held.id}`);
				},
			},
		},
		{
			approval: {
				wait: {
					data: (s) => ({ orderId: s.input.orderId }),
					validate: (raw) => raw as Decision,
					deadline: 500,
				},
			},
		},
		{
			refund: (s) => {
				effects.push("refund");
				return s.approval.approved ? "refunded" : "refused";
			},
		},
	);
	const options = {
		pipes: { simple, refunds },
		store,
		events,
		scheduler,
		clock,
	};
	return {
		effects,
		clock,
		store,
		events,
		scheduler,
		options,
		engine: createEngine(options),
	};
}

describe("createEngine", () => {
	test("start runs a pipe to its end and keeps it as JSON", async () => {
		const { engine, store } = setup();
		const run = await engine.start("simple", 20, { runId: "r1" });
		expect(run).toMatchObject({
			runId: "r1",
			pipe: "simple",
			status: "ok",
			output: 41,
			input: 20,
			waits: [],
			createdAt: 1000,
		});
		expect(run.version).toMatch(/^1:/);
		expect(run.snapshot?.at).toBeNull();
		expect(run.revision).toBeGreaterThan(0);
		expect(await engine.get("r1")).toEqual(run);
		expect(copy(store.runs.get("r1"))).toEqual(run);
	});

	test("start suspends at a wait, signal resumes it to its end", async () => {
		const { engine, effects } = setup();
		const run = await engine.start("refunds", { orderId: "o1" });
		expect(run.status).toBe("suspended");
		expect(run.waits).toEqual([
			{
				path: "approval",
				token: expect.any(String),
				data: { orderId: "o1" },
				deadline: 1500,
			},
		]);
		const token = run.waits[0]?.token ?? "";
		const done = await engine.signal({ token }, { approved: true });
		expect(done).toMatchObject({ status: "ok", output: "refunded", waits: [] });
		expect(effects).toEqual(["hold o1", "refund"]);

		const other = await engine.start("refunds", { orderId: "o2" });
		const byPath = await engine.signal(
			{ runId: other.runId, path: "approval" },
			{ approved: false },
		);
		expect(byPath.output).toBe("refused");
	});

	test("a signal that does not apply is a conflict or a snapshot-mismatch", async () => {
		const { engine } = setup();
		const run = await engine.start("refunds", { orderId: "o1" });
		const codeOf = (p: Promise<unknown>) =>
			p.then(
				() => "resolved",
				(e) =>
					e instanceof EsteiraError
						? `${e.code}:${"reason" in e.details ? e.details.reason : ""}`
						: String(e),
			);
		expect(await codeOf(engine.signal({ token: "nope" }, {}))).toBe(
			"conflict:missing",
		);
		expect(
			await codeOf(engine.signal({ runId: run.runId, path: "refund" }, {})),
		).toBe("snapshot-mismatch:signal");
		await engine.signal(
			{ runId: run.runId, path: "approval" },
			{ approved: true },
		);
		expect(
			await codeOf(engine.signal({ runId: run.runId, path: "approval" }, {})),
		).toBe("conflict:status");
		expect(await codeOf(engine.retry("ghost"))).toBe("conflict:missing");
	});

	test("a wait deadline becomes a job; a due job cancels the run (compensating it)", async () => {
		const { engine, scheduler, clock, effects } = setup();
		const run = await engine.start("refunds", { orderId: "o1" });
		expect(scheduler.jobs).toEqual([
			{ at: 1500, runId: run.runId, reason: "deadline" },
		]);
		const job = scheduler.jobs[0] as Job;
		expect((await engine.fire(job))?.status).toBe("suspended"); // not due yet
		await clock.advance(500);
		const cancelled = await engine.fire(job);
		expect(cancelled).toMatchObject({ status: "cancelled", waits: [] });
		expect(effects).toEqual(["hold o1", "release h-o1"]);
		expect((await engine.fire(job))?.status).toBe("cancelled"); // a second delivery does nothing
		expect(effects).toEqual(["hold o1", "release h-o1"]);
	});

	test("an idempotency key gives the same run back without running it again", async () => {
		const { engine, effects } = setup();
		const first = await engine.start(
			"refunds",
			{ orderId: "o1" },
			{ idempotencyKey: "k1" },
		);
		const again = await engine.start(
			"refunds",
			{ orderId: "o1" },
			{ idempotencyKey: "k1" },
		);
		expect(again.runId).toBe(first.runId);
		expect(again).toEqual(first);
		expect(effects).toEqual(["hold o1"]);
	});

	test("two engines signalling the same run: one wins, the other gets a conflict", async () => {
		const { options, effects } = setup();
		const one = createEngine(options);
		const two = createEngine(options);
		const run = await one.start("refunds", { orderId: "o1" });
		const token = run.waits[0]?.token ?? "";
		const results = await Promise.allSettled([
			one.signal({ token }, { approved: true }),
			two.signal({ token }, { approved: true }),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		const lost = results.find((r) => r.status === "rejected");
		expect(lost?.status === "rejected" && lost.reason).toMatchObject({
			code: "conflict",
			details: { reason: "revision", runId: run.runId },
		});
		expect(effects).toEqual(["hold o1", "refund"]);
	});

	test("a worker that loses the compare-and-set at a checkpoint stops without running more", async () => {
		const store = fakeStore();
		const counts = { slow: 0, next: 0 };
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const flow = pipe<number, number>("flow")(
			{
				slow: async (s) => {
					counts.slow++;
					if (counts.slow === 1) await gate; // the first worker hangs here
					return s.input;
				},
			},
			{
				next: (s) => {
					counts.next++;
					return s.slow + 1;
				},
			},
		);
		const first = createEngine({ pipes: { flow }, store });
		const second = createEngine({ pipes: { flow }, store });
		const hung = first.start("flow", 1, { runId: "r" });
		while (!store.runs.has("r")) await undefined;
		// The first worker looks dead: another one takes the "running" run over.
		const taken = await second.retry("r");
		expect(taken).toMatchObject({ status: "ok", output: 2 });
		release();
		const late = await hung;
		expect(late).toEqual(taken); // the loser gives back the run as the winner wrote it
		expect(counts).toEqual({ slow: 2, next: 1 }); // at least once per step, never past a lost checkpoint
	});

	test("cancel compensates a suspended run", async () => {
		const { engine, effects, events } = setup();
		const run = await engine.start("refunds", { orderId: "o1" });
		const cancelled = await engine.cancel(run.runId);
		expect(cancelled.status).toBe("cancelled");
		expect(cancelled.error).toBeUndefined();
		expect(effects).toEqual(["hold o1", "release h-o1"]);
		const types = (await events.read(run.runId)).map((e) => e.type);
		expect(types.slice(-3)).toEqual(["run:start", "node:undo", "run:end"]);
		await expect(engine.cancel(run.runId)).rejects.toMatchObject({
			code: "conflict",
			details: { reason: "status", status: "cancelled" },
		});
	});

	test("retry resumes a failed run from its last checkpoint", async () => {
		const store = fakeStore();
		const calls: string[] = [];
		let fail = true;
		const flaky = pipe<string, string>("flaky")(
			{
				first: (s) => {
					calls.push("first");
					return s.input;
				},
			},
			{
				second: (s) => {
					calls.push("second");
					if (fail) throw new TypeError("down");
					return `${s.first}!`;
				},
			},
		);
		const engine = createEngine({ pipes: { flaky }, store });
		const failed = await engine.start("flaky", "x");
		expect(failed).toMatchObject({
			status: "error",
			error: { name: "TypeError", message: "down" },
		});
		expect(failed.snapshot?.at).toBe("second");
		fail = false;
		const done = await engine.retry(failed.runId);
		expect(done).toMatchObject({ status: "ok", output: "x!" });
		expect(done.error).toBeUndefined();
		expect(calls).toEqual(["first", "second", "second"]);
	});

	test("history gives the recorded events in order, as JSON, from an offset", async () => {
		const { engine } = setup();
		const run = await engine.start("refunds", { orderId: "o1" });
		await engine.signal(
			{ token: run.waits[0]?.token ?? "" },
			{ approved: true },
		);
		const all = await engine.history(run.runId);
		expect(all.filter((e) => e.type.startsWith("run:"))).toMatchObject([
			{ type: "run:start", resumed: false },
			{ type: "run:end", status: "suspended" },
			{ type: "run:start", resumed: true },
			{ type: "run:end", status: "ok" },
		]);
		expect(all.some((e) => "description" in e)).toBe(false);
		expect(all.some((e) => "output" in e)).toBe(false); // no capture: no values
		expect(await engine.history(run.runId, 2)).toEqual(all.slice(2));
	});

	test("events keep errors as plain data, and capture with redact governs values", async () => {
		const store = fakeStore();
		const events = fakeEvents();
		const boom = pipe<number, number>("boom")(
			{ secret: (s) => s.input },
			{
				fail: () => {
					throw new RangeError("nope");
				},
			},
		);
		const engine = createEngine({
			pipes: { boom },
			store,
			events,
			capture: {
				redact: (value) => (typeof value === "number" ? "***" : value),
			},
		});
		const live: RunEvent[] = [];
		const stop = engine.subscribe({ pipe: "boom" }, (e) => live.push(e));
		const run = await engine.start("boom", 7);
		stop();
		const all = await engine.history(run.runId);
		expect(live).toEqual(all);
		const end = all.find((e) => e.type === "node:end" && e.path === "secret");
		expect(end).toMatchObject({ output: "***" });
		const failed = all.find((e) => e.type === "node:end" && e.path === "fail");
		expect(failed).toMatchObject({
			error: { name: "RangeError", message: "nope" },
		});
	});

	test("list pages through the store; handle answers commands with plain replies", async () => {
		const { engine } = setup();
		await engine.start("simple", 1, { runId: "a" });
		await engine.start("simple", 2, { runId: "b" });
		await engine.start("refunds", { orderId: "o" }, { runId: "c" });
		const page = await engine.list({ pipe: "simple", limit: 1 });
		expect(page.runs.map((r) => r.runId)).toEqual(["a"]);
		expect(
			(await engine.list({ pipe: "simple", cursor: page.cursor })).runs.map(
				(r) => r.runId,
			),
		).toEqual(["b"]);
		expect((await engine.handle({ type: "get", runId: "a" })).type).toBe("run");
		expect(
			await engine.handle({ type: "list", query: { status: "suspended" } }),
		).toMatchObject({
			type: "runs",
			runs: [{ runId: "c" }],
		});
		expect(
			await engine.handle({ type: "describe", pipe: "simple" }),
		).toMatchObject({
			type: "description",
			description: { name: "simple" },
		});
		expect(await engine.handle({ type: "spec", pipe: "simple" })).toMatchObject(
			{ type: "spec" },
		);
		expect(await engine.handle({ type: "retry", runId: "a" })).toEqual({
			type: "error",
			error: {
				name: "EsteiraError",
				code: "conflict",
				message: expect.any(String),
				details: { reason: "status", runId: "a", status: "ok" },
			},
		});
		expect(
			await engine.handle({ type: "start", pipe: "nope", input: 1 }),
		).toMatchObject({
			type: "error",
			error: { name: "TypeError" },
		});
	});

	test("a trigger starts runs with its key; a sync pipe runs too", async () => {
		const store = fakeStore();
		const sum = pipe.sync<number, number>("sum")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a * 10 },
		);
		const engine = createEngine({ pipes: { sum }, store });
		let push: (pipe: string, input: unknown, key?: string) => Promise<void> =
			async () => {};
		const trigger: Trigger = {
			subscribe(start) {
				push = start;
				return () => {};
			},
		};
		engine.connect(trigger);
		await push("sum", 1, "k");
		await push("sum", 1, "k");
		const { runs } = await engine.list();
		expect(runs).toHaveLength(1);
		expect(runs[0]).toMatchObject({
			status: "ok",
			output: 20,
			idempotencyKey: "k",
		});
	});
});
