import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { failureOf } from "../domain/errors";
import type { Context, PipeEvent } from "../types";
import { execute } from "./driver-async";
import type { Sink } from "./hooks";

function deferred<T = unknown>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Recorded = PipeEvent & { input?: unknown; output?: unknown };
function recordingSink() {
	const events: Recorded[] = [];
	const sink: Sink = {
		emit(event, values) {
			events.push({ ...event, ...values });
		},
	};
	const types = () =>
		events.map((e) => {
			switch (e.type) {
				case "node:start":
					return `start ${e.path}`;
				case "node:end":
					return `end ${e.path} ${e.status}`;
				case "node:choice":
					return `choice ${e.path} ${e.choice}`;
				case "node:retry":
					return `retry ${e.path} ${e.attempt}`;
				default:
					return e.type;
			}
		});
	return { sink, events, types };
}

// bun test fails a test on any unhandled rejection raised while it runs: the ticks at the end of the
// tests about late results keep each test alive until the late promises have settled.

class Boom extends Error {}

describe("parallel", () => {
	test("branches enter the state and the stage output is the branches object", async () => {
		let state: unknown;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{ parallel: { x: (s) => s.a + 1, y: async (s) => s.a + 2 } },
			{
				z: (s) => {
					state = { ...s };
					return s.x + s.y;
				},
			},
		);
		expect(await p.run(1)).toBe(5);
		expect(state).toEqual({ input: 1, a: 1, x: 2, y: 3 });
		const last = pipe<number>("q")({
			parallel: { x: (s) => s.input, y: () => "y" },
		});
		expect(await last.run(7)).toEqual({ x: 7, y: "y" });
	});

	test("keys follow declaration order, not completion order", async () => {
		const slow = deferred<number>();
		const p = pipe<number>("p")({
			parallel: { first: () => slow.promise, second: async () => 2 },
		});
		const running = p.run(0);
		await tick();
		slow.resolve(1);
		expect(Object.keys((await running) as object)).toEqual(["first", "second"]);
	});

	test("branches receive the state from before the parallel", async () => {
		const seen: string[][] = [];
		const late = deferred<void>();
		const p = pipe<number>("p")({
			parallel: {
				x: () => 1,
				y: async (s) => {
					await late.promise;
					seen.push(Object.keys(s));
					return 2;
				},
			},
		});
		const running = p.run(0);
		await tick();
		late.resolve();
		await running;
		expect(seen).toEqual([["input"]]);
	});

	test("all branches start together without concurrency", async () => {
		const started: string[] = [];
		const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
		const branch = (name: string, i: number) => async () => {
			started.push(name);
			await gates[i]?.promise;
			return i;
		};
		const p = pipe<number>("p")({
			parallel: { a: branch("a", 0), b: branch("b", 1), c: branch("c", 2) },
		});
		const running = p.run(0);
		await tick();
		expect(started).toEqual(["a", "b", "c"]);
		for (const gate of gates) gate.resolve();
		await running;
	});

	test("concurrency 2 runs at most two at a time, in declaration order", async () => {
		const started: string[] = [];
		const gates = new Map<string, ReturnType<typeof deferred<void>>>();
		const branch = (name: string) => async () => {
			started.push(name);
			const gate = deferred<void>();
			gates.set(name, gate);
			await gate.promise;
			return name;
		};
		const p = pipe<number>("p")({
			parallel: {
				a: branch("a"),
				b: branch("b"),
				c: branch("c"),
				d: branch("d"),
			},
			concurrency: 2,
		});
		const running = p.run(0);
		await tick();
		expect(started).toEqual(["a", "b"]);
		gates.get("b")?.resolve();
		await tick();
		expect(started).toEqual(["a", "b", "c"]);
		gates.get("a")?.resolve();
		await tick();
		expect(started).toEqual(["a", "b", "c", "d"]);
		gates.get("c")?.resolve();
		gates.get("d")?.resolve();
		expect(await running).toEqual({ a: "a", b: "b", c: "c", d: "d" });
	});

	test("a failing branch rejects at once with its original error and aborts the siblings", async () => {
		const boom = new Boom("x");
		const fail = deferred<void>();
		let sibling: Context<unknown> | undefined;
		const p = pipe<number>("p")({
			parallel: {
				ignores: (_s, ctx) => {
					sibling = ctx;
					return new Promise<number>(() => {});
				},
				fails: async () => {
					await fail.promise;
					throw boom;
				},
			},
		});
		const running = p.run(0);
		await tick();
		fail.resolve();
		await expect(running).rejects.toBe(boom);
		expect(sibling?.signal.aborted).toBe(true);
		expect(sibling?.signal.reason).toBe(boom);
		expect(failureOf(boom)).toEqual({
			pipe: "p",
			path: "fails",
			attempt: 1,
			phase: "step",
		});
	});

	test("late sibling results are dropped, a sibling rethrowing the reason keeps the failure info, nothing is unhandled", async () => {
		const boom = new Boom("x");
		const late = deferred<number>();
		const p = pipe<number>("p")(
			{
				parallel: {
					a: async (_s, ctx) => {
						await late.promise;
						throw ctx.signal.reason;
					},
					b: async () => {
						await tick();
						throw boom;
					},
					c: () => late.promise.then(() => 3),
				},
			},
			{ after: () => "never" },
		);
		const { sink, types } = recordingSink();
		const running = execute(compiledOf(p), 0, {}, { sink });
		await expect(running).rejects.toBe(boom);
		const count = types().length;
		late.resolve(1);
		await tick();
		await tick();
		expect(failureOf(boom)?.path).toBe("b");
		expect(types()).toHaveLength(count);
	});

	test("queued branches never start after a failure and end skipped", async () => {
		const started: string[] = [];
		const boom = new Boom("x");
		const p = pipe<number>("p")({
			parallel: {
				a: async () => {
					started.push("a");
					throw boom;
				},
				b: () => {
					started.push("b");
					return 1;
				},
				c: () => {
					started.push("c");
					return 1;
				},
			},
			concurrency: 1,
		});
		const { sink, types } = recordingSink();
		await expect(execute(compiledOf(p), 0, {}, { sink })).rejects.toBe(boom);
		await tick();
		expect(started).toEqual(["a"]);
		expect(types()).toEqual([
			"run:start",
			"start (a+b+c)",
			"start a",
			"end a error",
			"end b skipped",
			"end c skipped",
			"end (a+b+c) error",
			"run:end",
		]);
	});

	test("running siblings end aborted, deepest first, and emit nothing after that", async () => {
		const boom = new Boom("x");
		const late = deferred<void>();
		const inner = pipe<unknown>("inner")(
			{
				slow: async () => {
					await late.promise;
					return 1;
				},
			},
			{ next: () => 2 },
		);
		const p = pipe<number>("p")({
			parallel: {
				nested: { pipe: inner },
				fails: async () => {
					await tick();
					throw boom;
				},
			},
		});
		const { sink, types } = recordingSink();
		await expect(execute(compiledOf(p), 0, {}, { sink })).rejects.toBe(boom);
		const before = types();
		late.resolve();
		await tick();
		await tick();
		expect(types()).toEqual(before);
		expect(before).toEqual([
			"run:start",
			"start (nested+fails)",
			"start nested",
			"start nested/slow",
			"start fails",
			"end fails error",
			"end nested/slow aborted",
			"end nested aborted",
			"end (nested+fails) error",
			"run:end",
		]);
	});

	test("an external abort reaches the branches and ends the run aborted", async () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		const p = pipe<number>("p")({
			parallel: {
				a: (_s, ctx) =>
					new Promise<number>((_resolve, reject) => {
						ctx.signal.addEventListener("abort", () =>
							reject(ctx.signal.reason),
						);
					}),
				b: () => new Promise<number>(() => {}),
			},
		});
		const { sink, events } = recordingSink();
		const running = execute(
			compiledOf(p),
			0,
			{ signal: controller.signal },
			{ sink },
		);
		await tick();
		controller.abort(reason);
		await expect(running).rejects.toBe(reason);
		expect(events.at(-1)).toMatchObject({ type: "run:end", status: "aborted" });
		expect(failureOf(reason)?.phase).toBe("abort");
	});

	test("a branch can be a mounted pipe or a step with retry", async () => {
		let tries = 0;
		const boom = new Boom("raw");
		const enrich = pipe<number>("enrich")({ raw: (s) => s.input * 2 });
		const broken = pipe<number>("broken")({
			raw: (): number => {
				throw boom;
			},
		});
		const p = pipe<number>("p")({
			parallel: {
				profile: { pipe: enrich, from: (s) => s.input },
				flaky: {
					run: () => {
						if (++tries < 2) throw new Boom("again");
						return tries;
					},
					retry: { times: 1 },
				},
			},
		});
		expect(await p.run(5)).toEqual({ profile: 10, flaky: 2 });
		const q = pipe<number>("q")({
			parallel: {
				profile: { pipe: broken, from: (s) => s.input },
				other: () => 1,
			},
		});
		await expect(q.run(1)).rejects.toBe(boom);
		expect(failureOf(boom)?.path).toBe("profile/raw");
	});
});
