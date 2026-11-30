import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import type { CompiledNode, CompiledPipe, StepNode } from "../domain/node";
import type { Clock, PipeEvent } from "../types";
import { execute } from "./driver-async";
import { executeSync } from "./driver-sync";
import type { Sink } from "./hooks";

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

// Declares sync pipes outside the static types (to reach cases the types forbid).
type LooseSync = { run(input?: unknown, options?: object): unknown };
const looseSync = pipe.sync as unknown as (
	name: string,
) => (...stages: unknown[]) => LooseSync;

class Boom extends Error {}

function thrown(fn: () => unknown): unknown {
	try {
		fn();
	} catch (error) {
		return error;
	}
	throw new Error("did not throw");
}

describe("executeSync", () => {
	test("run returns the value directly", () => {
		const p = pipe.sync<number, number>("p")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a * 2 },
		);
		const out = p.run(1);
		expect(out).not.toBeInstanceOf(Promise);
		expect(out).toBe(4);
		const n: number = p.run(2);
		expect(n).toBe(6);
	});

	test("accumulates state; nested pipe with ctx.parent; strategy; when", () => {
		let parent: unknown;
		const inner = pipe.sync<number, number, { a: number }>("inner")({
			x: (s, ctx) => {
				parent = ctx.parent;
				return s.input * 10;
			},
		});
		const p = pipe.sync<number>("p")(
			{ a: (s) => s.input + 1 },
			{ n: { pipe: inner, from: (s) => s.a } },
			{
				m: {
					strategy: (s) => (s.n > 10 ? ("big" as const) : ("small" as const)),
					cases: { big: () => "B", small: () => "S" },
				},
			},
			{ w: { when: (s) => s.m === "S", then: () => "never" } },
			{ out: (s) => `${s.n} ${s.m} ${String(s.w)}` },
		);
		expect(p.run(1)).toBe("20 B undefined");
		expect(parent).toMatchObject({ input: 1, a: 2 });
	});

	test("parallel branches run in declaration order, keys too", () => {
		const order: string[] = [];
		const p = pipe.sync<number>("p")({
			parallel: {
				z: () => {
					order.push("z");
					return 1;
				},
				a: () => {
					order.push("a");
					return 2;
				},
			},
		});
		expect(Object.keys(p.run(0) as object)).toEqual(["z", "a"]);
		expect(order).toEqual(["z", "a"]);
	});

	test("a failing branch stops the remaining branches, which end skipped", () => {
		const boom = new Boom("x");
		const { sink, types } = recordingSink();
		let ran = false;
		const p = pipe.sync<number>("p")({
			parallel: {
				a: (): number => {
					throw boom;
				},
				b: () => {
					ran = true;
					return 1;
				},
			},
		});
		expect(thrown(() => executeSync(compiledOf(p), 0, {}, { sink }))).toBe(
			boom,
		);
		expect(ran).toBe(false);
		expect(types()).toEqual([
			"run:start",
			"start (a+b)",
			"start a",
			"end a error",
			"end b skipped",
			"end (a+b) error",
			"run:end",
		]);
	});

	test("retry is immediate and ignores the clock", () => {
		let sleeps = 0;
		const clock: Clock = {
			now: () => 0,
			sleep: () => {
				sleeps++;
				return Promise.resolve();
			},
		};
		const { sink, events } = recordingSink();
		let calls = 0;
		const p = pipe.sync<number>("p")({
			a: {
				run: () => {
					if (++calls < 3) throw new Boom("again");
					return calls;
				},
				retry: { times: 2 },
			},
		});
		expect(executeSync(compiledOf(p), 0, { clock }, { sink })).toBe(3);
		expect(sleeps).toBe(0);
		const retries = events.filter((e) => e.type === "node:retry");
		expect(retries.map((e) => e.type === "node:retry" && e.delay)).toEqual([
			0, 0,
		]);
	});

	test("the signal is checked between nodes only", () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		let ran = false;
		const p = pipe.sync<number>("p")(
			{
				a: (s) => {
					controller.abort(reason);
					return s.input;
				},
			},
			{
				b: () => {
					ran = true;
					return 1;
				},
			},
		);
		expect(thrown(() => p.run(1, { signal: controller.signal }))).toBe(reason);
		expect(ran).toBe(false);
		expect(failureOf(reason)).toMatchObject({ path: "b", phase: "abort" });
	});

	test("a step returning a promise throws EsteiraError sync-violation, and its rejection is handled", async () => {
		const p = looseSync("p")({ a: () => Promise.reject(new Boom("async")) });
		const error = thrown(() => p.run(0));
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "sync-violation",
			details: { reason: "promise", path: "a" },
		});
		expect(failureOf(error)).toMatchObject({ path: "a", phase: "step" });
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	test("a predicate, selector or from returning a promise throws EsteiraError sync-violation", () => {
		const inner = pipe.sync<unknown>("inner")({ x: () => 1 });
		const cases = [
			looseSync("p")({
				w: { when: () => Promise.resolve(true), then: () => 1 },
			}),
			looseSync("p")({
				w: { strategy: () => Promise.resolve("a"), cases: { a: () => 1 } },
			}),
			looseSync("p")({ w: { pipe: inner, from: () => Promise.resolve(1) } }),
		];
		const phases = cases.map((p) => {
			const error = thrown(() => p.run(0));
			expect(error).toMatchObject({ code: "sync-violation" });
			return failureOf(error)?.phase;
		});
		expect(phases).toEqual(["choice", "choice", "select"]);
	});

	test("a timeout or an async node reached by executeSync throws EsteiraError sync-violation", () => {
		const step = (options?: StepNode["options"]): CompiledNode => ({
			kind: "step",
			name: "a",
			path: "a",
			mode: "sync",
			fn: () => 1,
			...(options ? { options } : {}),
		});
		const tree = (node: CompiledNode): CompiledPipe => ({
			name: "hand",
			mode: "sync",
			root: {
				kind: "pipe",
				name: "hand",
				path: "",
				mode: "sync",
				stages: [node],
			},
			byPath: new Map([["a", node]]),
			facts: { usesCtx: false, waits: false, undos: false },
			describe: () => ({
				name: "hand",
				kind: "pipe",
				path: "",
				mode: "sync",
				children: [],
			}),
		});
		const timed = thrown(() => executeSync(tree(step({ timeout: 5 })), 0, {}));
		expect(timed).toMatchObject({
			name: "EsteiraError",
			code: "sync-violation",
			details: { reason: "timeout" },
		});
		const asyncPipe = pipe<number>("async")({ a: async (s) => s.input });
		const asyncNode = thrown(() => executeSync(compiledOf(asyncPipe), 0, {}));
		expect(asyncNode).toMatchObject({
			name: "EsteiraError",
			code: "sync-violation",
			details: { reason: "async-node", path: "a" },
		});
		const sync = pipe.sync<number>("s")({ a: (s) => s.input });
		const replaced = thrown(() =>
			executeSync(compiledOf(sync), 0, {
				replace: { a: { run: () => 1, timeout: 5 } },
			}),
		);
		expect(replaced).toMatchObject({ code: "declaration" });
	});

	test("a checkpoint returning a promise throws EsteiraError sync-violation with phase snapshot", () => {
		const p = pipe.sync<number>("p")({ a: (s) => s.input }, { b: () => 2 });
		let calls = 0;
		const error = thrown(() =>
			executeSync(
				compiledOf(p),
				0,
				{},
				{
					checkpoint: () => {
						calls++;
						return Promise.resolve("snap");
					},
				},
			),
		);
		expect(error).toMatchObject({ code: "sync-violation" });
		expect(failureOf(error)).toMatchObject({ path: "a", phase: "snapshot" });
		expect(calls).toBe(1);
	});

	test("emits the same events as the async executor for a common pipe", async () => {
		const stages = (n: { concurrency?: number }) => [
			{ a: (s: { input: number }) => s.input },
			{ parallel: { x: () => 1, y: () => 2 }, ...n },
			{
				s: {
					strategy: () => "k",
					cases: { k: () => 3, j: () => 4 },
				},
			},
			{ w: { when: () => false, then: () => 5 } },
			{
				r: {
					run: (() => {
						let n = 0;
						return () => {
							if (++n < 2) throw new Boom("again");
							return n;
						};
					})(),
					retry: { times: 1 },
				},
			},
		];
		const loose = pipe as unknown as (
			name: string,
		) => (...s: unknown[]) => never;
		const a = loose("p")(...stages({ concurrency: 1 }));
		const s = looseSync("p")(...stages({}));
		const asyncSink = recordingSink();
		const syncSink = recordingSink();
		const outA = await execute(compiledOf(a), 1, {}, { sink: asyncSink.sink });
		const outS = executeSync(
			compiledOf(s as never),
			1,
			{},
			{ sink: syncSink.sink },
		);
		expect(outS).toEqual(outA);
		expect(syncSink.types()).toEqual(asyncSink.types());
		expect(syncSink.events[0]).toMatchObject({ mode: "sync" });
	});

	test("rethrows the original error with failureOf", () => {
		const boom = new Boom("x");
		const p = pipe.sync<number>("p")(
			{ a: (s) => s.input },
			{
				b: (): number => {
					throw boom;
				},
			},
		);
		const error = thrown(() => p.run(1));
		expect(error).toBe(boom);
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(boom)).toEqual({
			pipe: "p",
			path: "b",
			attempt: 1,
			phase: "step",
		});
	});

	test("a sync pipe mounted in an async pipe runs inside execute, branches one at a time", async () => {
		const inner = pipe.sync<number>("inner")({
			parallel: { x: (s) => s.input + 1, y: (s) => s.input + 2 },
		});
		const outer = pipe<number>("outer")({
			n: { pipe: inner, from: (s) => s.input },
		});
		const { sink, types } = recordingSink();
		expect(await execute(compiledOf(outer), 1, {}, { sink })).toEqual({
			x: 2,
			y: 3,
		});
		expect(types()).toEqual([
			"run:start",
			"start n",
			"start n/(x+y)",
			"start n/x",
			"end n/x ok",
			"start n/y",
			"end n/y ok",
			"end n/(x+y) ok",
			"end n ok",
			"run:end",
		]);
	});

	test("restored, startAt, replace and gate work in executeSync", () => {
		const calls: string[] = [];
		const p = pipe.sync<number, number>("p")(
			{
				a: (s) => {
					calls.push("a");
					return s.input;
				},
			},
			{
				b: (s) => {
					calls.push("b");
					return s.a + 1;
				},
			},
			{ c: (s) => s.b * 10 },
		);
		const c = compiledOf(p);
		expect(executeSync(c, 0, {}, { restored: new Map([["a", 4]]) })).toBe(50);
		expect(calls).toEqual(["b"]);
		expect(
			executeSync(
				c,
				0,
				{},
				{ startAt: { path: "c", state: { input: 0, a: 0, b: 7 } } },
			),
		).toBe(70);
		expect(p.runFrom("b", { input: 0, a: 1 })).toBe(20);
		expect(executeSync(c, 0, { replace: { b: () => 100 } })).toBe(1000);
		const gated: string[] = [];
		executeSync(c, 0, {}, { gate: (node) => void gated.push(node.path) });
		expect(gated).toEqual(["a", "b", "c"]);
		const error = thrown(() =>
			executeSync(c, 0, {}, { gate: () => Promise.resolve() }),
		);
		expect(error).toMatchObject({ code: "sync-violation" });
	});

	test('throw "text" rejects with the string', () => {
		const p = pipe.sync<number>("p")({
			a: () => {
				throw "text";
			},
		});
		expect(thrown(() => p.run(1))).toBe("text");
	});

	test("a checkpoint error is not retried and keeps the previous snapshot", () => {
		const boom = new Boom("disk");
		const inner = pipe.sync<unknown>("inner")({ x: () => 1 });
		const p = pipe.sync<number>("p")(
			{ a: () => 0 },
			{ b: { run: inner, retry: { times: 2 } } },
		);
		let calls = 0;
		const error = thrown(() =>
			executeSync(
				compiledOf(p),
				0,
				{},
				{
					checkpoint: (point) => {
						calls++;
						if (point.completed === "b/x") throw boom;
						return point.completed;
					},
				},
			),
		);
		expect(error).toBe(boom);
		expect(calls).toBe(2);
		expect(failureOf(boom)).toEqual({
			pipe: "p",
			path: "b/x",
			attempt: 1,
			phase: "snapshot",
			snapshot: "a",
		});
	});
});
