import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";
import { toMermaid } from "../observe/mermaid";
import { monitor } from "../observe/monitor";
import { renderTree } from "../observe/render";
import type { PipeEvent, SnapshotData } from "../types";

class Boom extends Error {
	override name = "Boom";
}

/** A log of the undos, by name and output. */
function journal() {
	const calls: string[] = [];
	const undo =
		(name: string) =>
		(output: unknown): void => {
			calls.push(`${name}:${JSON.stringify(output)}`);
		};
	return { calls, undo };
}

const fail = (): never => {
	throw new Boom("no");
};

describe("compensation (saga)", () => {
	test("a failed run undoes the completed nodes in reverse order, nested pipes, branches and items included", async () => {
		const { calls, undo } = journal();
		const inner = pipe<number, number>("inner")(
			{ a: { run: (s) => s.input + 1, undo: undo("inner/a") } },
			{ b: { run: (s) => s.a * 10, undo: undo("inner/b") } },
		);
		const flow = pipe<number>("saga")(
			{ reserve: { run: (s) => `r${s.input}`, undo: undo("reserve") } },
			{ sub: { pipe: inner, from: (s) => s.input, undo: undo("sub") } },
			{
				parallel: {
					x: { run: async () => "x", undo: undo("x") },
					y: { run: () => "y", undo: undo("y") },
				},
			},
			{
				items: {
					map: () => [1, 2],
					run: {
						run: (s: { input: number }) => s.input * 2,
						undo: undo("item"),
					},
				},
			},
			{ ship: fail },
		);
		const error = await flow.run(1).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(calls.slice(0, 2)).toEqual(["item:4", "item:2"]);
		expect(calls.slice(2, 4).sort()).toEqual(['x:"x"', 'y:"y"']);
		expect(calls.slice(4)).toEqual([
			"sub:20",
			"inner/b:20",
			"inner/a:2",
			'reserve:"r1"',
		]);
		expect(failureOf(error)?.compensation).toEqual([]);
		expect(failureOf(error)?.path).toBe("ship");
	});

	test("the undo gets the output, the state of its level and a ctx with a signal that is not aborted", async () => {
		const seen: unknown[] = [];
		const ac = new AbortController();
		const flow = pipe<number>("ctx")(
			{
				charge: {
					run: (s) => ({ id: `c${s.input}` }),
					undo: (c: { id: string }, s, ctx) => {
						seen.push(c.id, s.input, ctx.path, ctx.signal.aborted, ctx.runId);
					},
				},
			},
			{
				hang: (_s, ctx) =>
					new Promise((_r, reject) => {
						ctx.signal.addEventListener("abort", () =>
							reject(ctx.signal.reason),
						);
						ac.abort(new Boom("stop"));
					}),
			},
		);
		const error = await flow
			.run(7, { signal: ac.signal, runId: "r1" })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(seen).toEqual(["c7", 7, "charge", false, "r1"]);
	});

	test("an undo that fails does not stop the others and goes to failureOf(error).compensation", async () => {
		const { calls, undo } = journal();
		const refundError = new Error("refund down");
		const original = new Boom("ship failed");
		const flow = pipe<number>("failing-undo")(
			{ a: { run: () => 1, undo: undo("a") } },
			{
				b: {
					run: () => 2,
					undo: async () => {
						throw refundError;
					},
				},
			},
			{ c: { run: () => 3, undo: undo("c") } },
			{
				ship: () => {
					throw original;
				},
			},
		);
		const error = await flow.run(0).catch((e: unknown) => e);
		expect(error).toBe(original);
		expect(calls).toEqual(["c:3", "a:1"]);
		expect(failureOf(error)?.compensation).toEqual([
			{ path: "b", error: refundError },
		]);
		const outcome = await flow.start(0);
		expect(outcome.status).toBe("error");
		if (outcome.status === "error")
			expect(outcome.compensation).toEqual([{ path: "b", error: refundError }]);
	});

	test("compensate: false turns it off", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("off")(
			{ a: { run: () => 1, undo: undo("a") } },
			{ ship: fail },
		);
		const error = await flow
			.run(0, { compensate: false })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toEqual([]);
		expect(failureOf(error)?.compensation).toBeUndefined();
	});

	test("nothing is undone when the run succeeds, suspends, or a settled branch fails", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("quiet")(
			{ a: { run: () => 1, undo: undo("a") } },
			{
				parallel: {
					ok: { run: () => 2, undo: undo("ok") },
					bad: { run: fail, undo: undo("bad") },
				},
				settle: true,
			},
			{ approval: { wait: {} } },
		);
		const outcome = await flow.start(0);
		expect(outcome.status).toBe("suspended");
		expect(calls).toEqual([]);
		const ok = pipe<number>("fine")({ a: { run: () => 1, undo: undo("a") } });
		expect(await ok.run(0)).toBe(1);
		expect(calls).toEqual([]);
	});

	test("a settled branch that completed is undone, one that failed is not", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("settled")(
			{
				parallel: {
					ok: { run: () => 2, undo: undo("ok") },
					bad: { run: fail, undo: undo("bad") },
				},
				settle: true,
			},
			{ ship: fail },
		);
		await flow.run(0).catch(() => undefined);
		expect(calls).toEqual(["ok:2"]);
	});

	test("a when that ran is undone with its target's output; a skipped one is not", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("when")(
			{ yes: { when: () => true, run: () => "y", undo: undo("yes") } },
			{ no: { when: () => false, run: () => "n", undo: undo("no") } },
			{ ship: fail },
		);
		await flow.run(0).catch(() => undefined);
		expect(calls).toEqual(['yes:"y"']);
	});

	test("a strategy case with an undo is undone with the case output", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("case")(
			{
				pay: {
					strategy: () => "card" as const,
					cases: {
						card: { run: () => "paid", undo: undo("card") },
						pix: () => 1,
					},
				},
			},
			{ ship: fail },
		);
		await flow.run(0).catch(() => undefined);
		expect(calls).toEqual(['card:"paid"']);
	});

	test("node:undo events, the trail entry undone and the monitor", async () => {
		const events: PipeEvent[] = [];
		const watch = monitor();
		const trails: unknown[] = [];
		const flow = pipe<number>("events")(
			{ a: { run: () => 1, undo: () => undefined } },
			{
				b: {
					run: () => 2,
					undo: () => {
						throw new Boom("b");
					},
				},
			},
			{
				ship: (_s, ctx) => {
					trails.push(ctx.trail);
					throw new Boom("ship");
				},
			},
		);
		await flow
			.run(0, { observers: [(e) => events.push(e), watch], runId: "ev" })
			.catch(() => undefined);
		const undos = events.filter((e) => e.type === "node:undo");
		expect(
			undos.map((e) => e.type === "node:undo" && [e.path, e.status]),
		).toEqual([
			["b", "error"],
			["a", "ok"],
		]);
		const last = events.at(-1);
		expect(last?.type === "run:end" && last.status).toBe("error");
		const trail = trails[0] as { path: string; status: string }[];
		expect(trail.at(-1)).toMatchObject({ path: "a", status: "undone" });
		const view = watch.get("ev");
		expect(view?.root.children.map((n) => [n.path, n.status])).toEqual([
			["a", "undone"],
			["b", "ok"],
			["ship", "error"],
		]);
		expect(renderTree(flow.describe(), view)).toContain("a  ↶ undone");
		expect(toMermaid(flow.describe(), view)).toContain("classDef undone");
	});

	test("sync: the undos run in order, and a promise from one is a sync violation in compensation", () => {
		const { calls, undo } = journal();
		const flow = pipe.sync<number>("sync")(
			{ a: { run: (s) => s.input, undo: undo("a") } },
			// biome-ignore lint/suspicious/noExplicitAny: an async undo smuggled past the types
			{ b: { run: () => 2, undo: (() => Promise.resolve()) as any } },
			{ ship: fail },
		);
		let error: unknown;
		try {
			flow.run(5);
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toEqual(["a:5"]);
		const [failure] = failureOf(error)?.compensation ?? [];
		expect(failure?.path).toBe("b");
		expect(
			failure?.error instanceof EsteiraError &&
				failure.error.code === "sync-violation",
		).toBe(true);
	});

	test("a retry of its parent undoes the failed attempt before the next one; the last output is undone at the end", async () => {
		const { calls, undo } = journal();
		let attempt = 0;
		const inner = pipe<number, number>("inner")(
			{
				a: {
					run: () => {
						calls.push(`run:${++attempt}`);
						return attempt;
					},
					undo: undo("a"),
				},
			},
			{
				b: (s) => {
					if (s.a < 2) throw new Boom("again");
					return s.a;
				},
			},
		);
		const flow = pipe<number>("retry")(
			{
				sub: {
					run: { pipe: inner, from: (s) => s.input },
					retry: { times: 1 },
				},
			},
			{ ship: fail },
		);
		const events: PipeEvent[] = [];
		const error = await flow
			.run(0, { observers: [(e) => events.push(e)] })
			.catch((e: unknown) => e);
		expect(calls).toEqual(["run:1", "a:1", "run:2", "a:2"]);
		expect(failureOf(error)?.compensation).toEqual([]);
		expect(
			events.some((e) => e.type === "node:undo" && e.path === "sub/a"),
		).toBe(true);
		const order = events.map((e) =>
			e.type === "node:retry" || e.type === "node:undo" ? e.type : "",
		);
		expect(order.filter(Boolean).slice(0, 2)).toEqual([
			"node:retry",
			"node:undo",
		]);
	});

	test("an undo that fails while a retry undoes its attempt goes to the compensation of the run", async () => {
		const refund = new Error("refund down");
		let attempt = 0;
		const inner = pipe<number, number>("inner")(
			{
				a: {
					run: () => ++attempt,
					undo: (a: number) => {
						if (a === 1) throw refund;
					},
				},
			},
			{
				b: (s) => {
					if (s.a < 2) throw new Boom("again");
					return s.a;
				},
			},
		);
		const flow = pipe<number>("retry-fail")(
			{
				sub: {
					run: { pipe: inner, from: (s) => s.input },
					retry: { times: 1 },
				},
			},
			{ ship: fail },
		);
		const error = await flow.run(0).catch((e: unknown) => e);
		expect(failureOf(error)?.compensation).toEqual([
			{ path: "sub/a", error: refund },
		]);
		expect(
			await pipe<number>("ok")({
				sub: { pipe: inner, from: (s) => s.input },
			}).run(0),
		).toBe(3);
	});

	test("the snapshot of a compensated run marks the undone nodes: cancel undoes nothing, resume runs them again", async () => {
		const { calls, undo } = journal();
		let shipped = false;
		let runs = 0;
		const flow = pipe<number>("again")(
			{
				a: {
					run: (s) => {
						runs++;
						return s.input + 1;
					},
					undo: undo("a"),
				},
			},
			{ plain: (s) => s.a * 2 },
			{
				pay: {
					strategy: () => "card" as const,
					cases: { card: { run: () => "paid", undo: undo("card") } },
				},
			},
			{
				ship: () => {
					if (!shipped) throw new Boom("ship");
					return "shipped";
				},
			},
		);
		const snapshots: SnapshotData[] = [];
		const onSnapshot = (s: SnapshotData) => {
			snapshots.push(s);
		};
		const error = await flow.run(1, { onSnapshot }).catch((e: unknown) => e);
		expect(calls).toEqual(['card:"paid"', "a:2"]);
		const snapshot = failureOf(error)?.snapshot as SnapshotData;
		expect(snapshot).toBe(snapshots.at(-1) as SnapshotData);
		expect(snapshot.trail.slice(-2)).toMatchObject([
			{ path: "pay:card", status: "undone" },
			{ path: "a", status: "undone" },
		]);
		const stored = JSON.parse(JSON.stringify(snapshot)) as never;
		calls.length = 0;
		expect(await flow.cancel(stored)).toEqual({ compensated: [], failed: [] });
		expect(calls).toEqual([]);
		// A resume runs a and the case again, and a new failure undoes them once.
		const again = await flow.resume(stored).catch((e: unknown) => e);
		expect(again).toBeInstanceOf(Boom);
		expect(runs).toBe(2);
		expect(calls).toEqual(['card:"paid"', "a:2"]);
		shipped = true;
		calls.length = 0;
		expect(await flow.resume(stored)).toBe("shipped");
		expect(runs).toBe(3);
		expect(calls).toEqual([]);
	});

	test("a branch that ignores the abort and completes after its sibling failed is undone too", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("late")({
			parallel: {
				slow: {
					run: () =>
						new Promise<string>((resolve) =>
							setTimeout(() => resolve("slow"), 15),
						),
					undo: undo("slow"),
				},
				bad: async () => {
					await Promise.resolve();
					throw new Boom("bad");
				},
			},
		});
		const error = await flow.run(0).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toEqual(['slow:"slow"']);
	});

	test("an item of a concurrent map that completes after another item failed is undone too", async () => {
		const { calls, undo } = journal();
		const flow = pipe<number>("late-items")({
			items: {
				map: () => [1, 2, 3],
				concurrency: 2,
				run: {
					run: (s: { input: number }): Promise<number> =>
						s.input === 2
							? Promise.reject(new Boom("item"))
							: new Promise<number>((resolve) =>
									setTimeout(() => resolve(s.input * 10), 15),
								),
					undo: undo("item"),
				},
			},
		});
		const error = await flow.run(0).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Boom);
		// Item 3 never started: only item 1 had an effect.
		expect(calls).toEqual(["item:10"]);
	});

	test("a node inside a timed-out attempt that completes after the timeout is undone too", async () => {
		const { calls, undo } = journal();
		const inner = pipe<number, string>("inner")({
			a: {
				run: () =>
					new Promise<string>((resolve) => setTimeout(() => resolve("a"), 20)),
				undo: undo("a"),
			},
		});
		const flow = pipe<number>("late-timeout")({
			sub: { run: { pipe: inner, from: (s) => s.input }, timeout: 5 },
		});
		const error = await flow.run(0).catch((e: unknown) => e);
		expect(error instanceof EsteiraError && error.code).toBe("timeout");
		expect(calls).toEqual(['a:"a"']);
	});

	test("an undo that is not a function, or async in a sync pipe, is refused where the pipe is declared", () => {
		expect(() =>
			pipe<number>("bad")(
				// biome-ignore lint/suspicious/noExplicitAny: invalid on purpose
				{ a: { run: () => 1, undo: 3 as any } },
			),
		).toThrow("undo must be a function");
		expect(() =>
			pipe.sync<number>("bad-sync")(
				// @ts-expect-error an async undo in a sync pipe
				{ a: { run: () => 1, undo: async () => {} } },
			),
		).toThrow(EsteiraError);
	});
});
