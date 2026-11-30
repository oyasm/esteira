import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { codec } from "../declare/nodes";
import { EsteiraError, failureOf } from "../domain/errors";
import { monitor } from "../observe/monitor";
import type { PipeEvent, SnapshotData } from "../types";

class Boom extends Error {
	override name = "Boom";
}

function journal() {
	const calls: string[] = [];
	const undo =
		(name: string) =>
		(output: unknown): void => {
			calls.push(`${name}:${JSON.stringify(output)}`);
		};
	return { calls, undo };
}

describe("pipe.cancel(snapshot)", () => {
	test("compensates a suspended run from its snapshot, last completed first, outputs decoded", async () => {
		const { calls, undo } = journal();
		const stamps: unknown[] = [];
		const flow = pipe<number>("booking")(
			{ hold: { run: (s) => `seat-${s.input}`, undo: undo("hold") } },
			{
				at: {
					run: () => new Date(1000),
					codec: codec(
						(d: Date) => d.getTime(),
						(n) => new Date(n),
					),
					undo: (d: Date, s) => {
						stamps.push(d instanceof Date && d.getTime(), s.input, s.hold);
					},
				},
			},
			{
				items: {
					map: () => ["a", "b"],
					run: {
						run: (s: { input: string }) => s.input.toUpperCase(),
						undo: undo("item"),
					},
				},
			},
			{ approval: { wait: {} } },
			{ charge: { run: () => 1, undo: undo("charge") } },
		);
		const outcome = await flow.start(3);
		if (outcome.status !== "suspended")
			throw new Error("expected a suspension");
		const snapshot = JSON.parse(
			JSON.stringify(outcome.snapshot),
		) as typeof outcome.snapshot;
		const events: PipeEvent[] = [];
		const result = await flow.cancel(snapshot, {
			observers: [(e) => events.push(e)],
		});
		expect(result).toEqual({
			compensated: ["items/~1", "items/~0", "at", "hold"],
			failed: [],
		});
		expect(calls).toEqual(['item:"B"', 'item:"A"', 'hold:"seat-3"']);
		expect(stamps).toEqual([1000, 3, "seat-3"]);
		expect(
			events.map(
				(e) =>
					`${e.runId === outcome.snapshot.runId} ${e.type} ${"path" in e ? e.path : ""} ${"status" in e ? e.status : ""}`,
			),
		).toEqual([
			"true run:start  ",
			"true node:undo items/~1 ok",
			"true node:undo items/~0 ok",
			"true node:undo at ok",
			"true node:undo hold ok",
			"true run:end  ok",
		]);
	});

	test("observers see the cancel as a run: run:start (resumed), the undos, run:end; the monitor shows it", async () => {
		const refund = new Error("refund down");
		const flow = pipe<number>("watched")(
			{ a: { run: () => 1, undo: () => undefined } },
			{
				b: {
					run: () => 2,
					undo: () => {
						throw refund;
					},
				},
			},
			{ approval: { wait: {} } },
		);
		const outcome = await flow.start(0, { runId: "w1" });
		if (outcome.status !== "suspended")
			throw new Error("expected a suspension");
		const watch = monitor();
		const events: PipeEvent[] = [];
		await flow.cancel(outcome.snapshot, {
			observers: [watch, (e) => events.push(e)],
		});
		const start = events[0];
		expect(start?.type === "run:start" && start.resumed).toBe(true);
		const end = events.at(-1);
		expect(end?.type === "run:end" && [end.status, end.error]).toEqual([
			"error",
			refund,
		]);
		const view = watch.get("w1");
		expect(view?.status).toBe("error");
		expect(
			view?.root.children
				.filter((n) => n.path === "a" || n.path === "b")
				.map((n) => [n.path, n.status]),
		).toEqual([
			["a", "undone"],
			// A failed undo leaves the node as it was; the cancel run never ran it.
			["b", "pending"],
		]);
	});

	test("the snapshot of a run that compensated itself has nothing left to cancel", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("done-already")(
			{ a: { run: () => 1, undo: undo("a") } },
			{
				ship: () => {
					throw new Boom("ship");
				},
			},
		);
		const error = await flow
			.run(0, { onSnapshot: () => undefined })
			.catch((e: unknown) => e);
		expect(calls).toEqual(["a:1"]);
		const snapshot = failureOf(error)?.snapshot as SnapshotData;
		expect(await flow.cancel(snapshot as never)).toEqual({
			compensated: [],
			failed: [],
		});
		expect(calls).toEqual(["a:1"]);
	});

	test("compensates a failed run of compensate: false; failures are returned, not thrown", async () => {
		const { calls, undo } = journal();
		const refundError = new Error("refund down");
		const flow = pipe<number>("failed")(
			{ a: { run: () => 1, undo: undo("a") } },
			{
				b: {
					run: () => 2,
					undo: () => {
						throw refundError;
					},
				},
			},
			{
				pay: {
					strategy: () => "card" as const,
					cases: { card: { run: () => "paid", undo: undo("card") } },
				},
			},
			{
				ship: () => {
					throw new Boom("ship");
				},
			},
		);
		let last: SnapshotData | undefined;
		const error = await flow
			.run(0, {
				compensate: false,
				onSnapshot: (s) => {
					last = s;
				},
			})
			.catch((e: unknown) => e);
		expect(calls).toEqual([]);
		const snapshot = failureOf(error)?.snapshot as SnapshotData;
		expect(snapshot === last).toBe(true);
		const result = await flow.cancel(snapshot as never);
		expect(result.compensated).toEqual(["pay:card", "a"]);
		expect(result.failed).toEqual([{ path: "b", error: refundError }]);
		expect(calls).toEqual(['card:"paid"', "a:1"]);
	});

	test("a resumed run that fails compensates the nodes it restored too", async () => {
		const { calls, undo } = journal();
		let fail = true;
		const flow = pipe<number>("resumed")(
			{ a: { run: () => 1, undo: undo("a") } },
			{ approval: { wait: {} } },
			{ b: { run: () => 2, undo: undo("b") } },
			{
				ship: () => {
					if (fail) throw new Boom("ship");
					return "shipped";
				},
			},
		);
		const outcome = await flow.start(0);
		if (outcome.status !== "suspended")
			throw new Error("expected a suspension");
		const error = await flow
			.resume(outcome.snapshot, { signals: { approval: true } })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toEqual(["b:2", "a:1"]);
		fail = false;
		calls.length = 0;
		expect(
			await flow.resume(outcome.snapshot, { signals: { approval: true } }),
		).toBe("shipped");
		expect(calls).toEqual([]);
	});

	test("sync: returns directly; an undo that returns a promise is a sync violation", () => {
		const { calls, undo } = journal();
		const flow = pipe.sync<number>("sync")(
			{ a: { run: (s) => s.input, undo: undo("a") } },
			// biome-ignore lint/suspicious/noExplicitAny: an async undo smuggled past the types
			{ b: { run: () => 2, undo: (() => Promise.resolve()) as any } },
			{ approval: { wait: {} } },
		);
		const outcome = flow.start(4);
		if (outcome.status !== "suspended")
			throw new Error("expected a suspension");
		const result = flow.cancel(outcome.snapshot);
		expect(result.compensated).toEqual(["a"]);
		expect(result.failed.map((f) => f.path)).toEqual(["b"]);
		const [failure] = result.failed;
		expect(
			failure?.error instanceof EsteiraError &&
				failure.error.code === "sync-violation",
		).toBe(true);
		expect(calls).toEqual(["a:4"]);
	});

	test("a snapshot of another pipe is rejected (async) or thrown (sync)", async () => {
		const flow = pipe<number>("one")({ a: { run: () => 1, undo: () => 0 } });
		const other = pipe<number>("other")({ a: () => 1 });
		const snapshot = {
			pipe: "other",
			version: "x",
			runId: "r",
			input: 0,
			at: null,
			state: {},
			trail: [],
		};
		const error = await flow.cancel(snapshot as never).catch((e: unknown) => e);
		expect(error instanceof EsteiraError && error.code).toBe(
			"snapshot-mismatch",
		);
		const sync = pipe.sync<number>("one")({
			a: { run: () => 1, undo: () => 0 },
		});
		expect(() => sync.cancel(snapshot as never)).toThrow(EsteiraError);
		expect(other.name).toBe("other");
	});

	test("an undo inside a nested pipe sees the level rebuilt from the snapshot", async () => {
		const seen: unknown[] = [];
		const inner = pipe<number, number>("inner")(
			{ x: (s) => s.input * 2 },
			{
				y: {
					run: (s) => s.x + 1,
					undo: (y: number, s, ctx) => {
						seen.push(y, s.x, ctx.pipe, ctx.path);
					},
				},
			},
		);
		const flow = pipe<number>("outer")(
			{ sub: { pipe: inner, from: (s) => s.input } },
			{ approval: { wait: {} } },
		);
		const outcome = await flow.start(5);
		if (outcome.status !== "suspended")
			throw new Error("expected a suspension");
		await flow.cancel(outcome.snapshot);
		expect(seen).toEqual([11, 10, "inner", "sub/y"]);
	});
});
