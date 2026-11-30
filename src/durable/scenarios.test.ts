import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { manualClock } from "../exec/clock";
import { manualScheduler, memoryEvents, memoryStore } from "../testing";
import { createEngine } from "./engine";
import type { RunStore } from "./ports";

// End-to-end scenarios of durable runs over the in-memory references: what a host sees, not the engine parts.

describe("durable scenarios", () => {
	test("human approval: the run waits, a signal finishes it, history tells the story", async () => {
		const effects: string[] = [];
		const expense = pipe<{ amount: number }, string>("expense")(
			{
				submit: (s) => {
					effects.push("submit");
					return s.input.amount;
				},
			},
			{
				approval: {
					wait: {
						data: (s) => ({ amount: s.submit }),
						validate: (raw) => raw as { ok: boolean },
					},
				},
			},
			{
				pay: (s) => {
					effects.push("pay");
					return s.approval.ok ? "paid" : "denied";
				},
			},
		);
		const events = memoryEvents();
		const engine = createEngine({
			pipes: { expense },
			store: memoryStore(),
			events,
		});
		const waiting = await engine.start("expense", { amount: 90 });
		expect(waiting.status).toBe("suspended");
		expect(waiting.waits[0]?.data).toEqual({ amount: 90 });
		expect((await engine.list({ status: "suspended" })).runs).toHaveLength(1);
		const done = await engine.signal(
			{ token: waiting.waits[0]?.token ?? "" },
			{ ok: true },
		);
		expect(done).toMatchObject({ status: "ok", output: "paid" });
		expect(effects).toEqual(["submit", "pay"]);
		expect((await engine.list({ status: "suspended" })).runs).toHaveLength(0);
		const ends = (await engine.history(done.runId)).filter(
			(e) => e.type === "run:end",
		);
		expect(ends.map((e) => (e as { status: string }).status)).toEqual([
			"suspended",
			"ok",
		]);
	});

	test("expired deadline: the scheduler fires the job twice and the run is cancelled once", async () => {
		const effects: string[] = [];
		const clock = manualClock(0);
		const scheduler = manualScheduler();
		const booking = pipe<string, string>("booking")(
			{
				reserve: {
					run: (s) => {
						effects.push("reserve");
						return s.input;
					},
					undo: () => {
						effects.push("release");
					},
				},
			},
			{ confirm: { wait: { deadline: 1000 } } },
			{ done: () => "confirmed" },
		);
		const engine = createEngine({
			pipes: { booking },
			store: memoryStore(),
			scheduler,
			clock,
		});
		const run = await engine.start("booking", "room");
		await scheduler.fireDue(engine, clock.now()); // too early: nothing is due
		expect((await engine.get(run.runId))?.status).toBe("suspended");
		await clock.advance(1000);
		await scheduler.fireDue(engine, clock.now());
		await scheduler.fireDue(engine, clock.now()); // delivered again: a no-op
		expect((await engine.get(run.runId))?.status).toBe("cancelled");
		expect(effects).toEqual(["reserve", "release"]);
	});

	test("crash: a worker whose store dies mid-run leaves a checkpoint; another engine finishes without redoing steps", async () => {
		const calls: string[] = [];
		const flow = pipe<number, number>("flow")(
			{
				a: (s) => {
					calls.push("a");
					return s.input + 1;
				},
			},
			{
				b: (s) => {
					calls.push("b");
					return s.a + 1;
				},
			},
			{
				c: (s) => {
					calls.push("c");
					return s.b + 1;
				},
			},
			{
				d: (s) => {
					calls.push("d");
					return s.c + 1;
				},
			},
		);
		const store = memoryStore();
		const crashing = crashAfter(store, 2); // the third update and the ones after it reject
		const doomed = createEngine({ pipes: { flow }, store: crashing });
		await doomed.start("flow", 0, { runId: "r" }).catch(() => undefined);
		const stuck = await store.get("r");
		expect(stuck?.status).toBe("running"); // the process died holding it
		const doneBefore = [...calls];
		expect(doneBefore.length).toBeGreaterThan(0);

		const rescuer = createEngine({ pipes: { flow }, store });
		const finished = await rescuer.retry("r");
		expect(finished).toMatchObject({ status: "ok", output: 4 });
		// At most the step in flight at the crash runs a second time; the checkpointed ones never do.
		expect(calls.length).toBeLessThanOrEqual(5);
		expect(calls.filter((c) => c === "a")).toHaveLength(1);
	});

	test("two workers race for the compare-and-set: one finishes the run, the other stops", async () => {
		const effects: string[] = [];
		const store = memoryStore();
		const gate = pipe<string, string>("gate")(
			{ hold: { wait: { validate: (raw) => raw as string } } },
			{
				act: (s) => {
					effects.push(`act ${s.hold}`);
					return s.hold;
				},
			},
		);
		const one = createEngine({ pipes: { gate }, store });
		const two = createEngine({ pipes: { gate }, store });
		const run = await one.start("gate", "x");
		const token = run.waits[0]?.token ?? "";
		const results = await Promise.allSettled([
			one.signal({ token }, "go"),
			two.signal({ token }, "go"),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.find((r) => r.status === "rejected")).toMatchObject({
			reason: { code: "conflict" },
		});
		expect(effects).toEqual(["act go"]);
		expect((await store.get(run.runId))?.status).toBe("ok");
	});
});

/** A store whose `update` rejects from call number `after + 1` on: the worker lost its database. */
function crashAfter(store: RunStore, after: number): RunStore {
	let updates = 0;
	return {
		...store,
		async update(record, expectedRevision) {
			updates += 1;
			if (updates > after) throw new Error("connection lost");
			return store.update(record, expectedRevision);
		},
	};
}
