import { describe, expect, test } from "bun:test";
import { enrich, makeCheckout } from "../checkout.fixtures";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import type { CompiledNode, FnStep } from "../domain/node";
import type { Clock, Context, PipeEvent } from "../types";
import { manualClock } from "./clock";
import { execute } from "./driver-async";
import type { Internal, Sink } from "./hooks";
import { EMPTY_TRAIL } from "./state";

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
	const nodes: (CompiledNode | undefined)[] = [];
	const sink: Sink = {
		emit(event, values, node) {
			events.push({ ...event, ...values });
			nodes.push(node);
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
	return { sink, events, nodes, types };
}

/** A clock that counts now() calls. */
function countingClock(): Clock & { calls: number } {
	const clock = {
		calls: 0,
		now() {
			clock.calls++;
			return 0;
		},
		sleep: () => Promise.resolve(),
	};
	return clock;
}

// Declares pipes outside the static types (to reach cases the types forbid).
type Loose = { run(input?: unknown, options?: object): Promise<unknown> };
const loose = pipe as unknown as (
	name: string,
) => (...stages: unknown[]) => Loose;

class Boom extends Error {}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("did not reject");
}

describe("execute", () => {
	test("accumulates state by key and returns the last output", async () => {
		let seen: unknown;
		const p = pipe<number, number>("p")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a * 2 },
			{
				c: (s) => {
					seen = { ...s };
					return s.a + s.b;
				},
			},
		);
		expect(await p.run(1)).toBe(6);
		expect(seen).toEqual({ input: 1, a: 2, b: 4 });
	});

	test("awaits async steps and keeps sync ones sync", async () => {
		const p = pipe<number>("p")(
			{ a: async (s) => s.input + 1 },
			{ b: (s) => s.a * 10 },
			{ c: async (s) => `${s.b}` },
		);
		expect(await p.run(1)).toBe("20");
	});

	test("ctx has runId, path, attempt, pipe and signal", async () => {
		let got: Context<unknown> | undefined;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: (s, ctx) => {
					got = ctx;
					return s.a;
				},
			},
		);
		await p.run(1, { runId: "r1" });
		expect(got?.path).toBe("b");
		expect(got?.attempt).toBe(1);
		expect(got?.pipe).toBe("p");
		expect(got?.runId).toBe("r1");
		expect(got?.signal).toBeInstanceOf(AbortSignal);
	});

	test("rethrows the original error, and failureOf tells where", async () => {
		const boom = new Boom("x");
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: (): number => {
					throw boom;
				},
			},
		);
		const error = await rejection(p.run(1));
		expect(error).toBe(boom);
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)).toEqual({
			pipe: "p",
			path: "b",
			attempt: 1,
			phase: "step",
		});
	});

	test("a rejected async step is marked too", async () => {
		const boom = new Boom("x");
		const p = pipe<number>("p")({
			a: async () => {
				throw boom;
			},
		});
		await expect(p.run(1)).rejects.toBe(boom);
		expect(failureOf(boom)?.path).toBe("a");
	});

	test('throw "text" rejects with the string and has no failure info', async () => {
		const p = pipe<number>("p")({
			a: () => {
				throw "text";
			},
		});
		const error = await rejection(p.run(1));
		expect(error).toBe("text");
		expect(failureOf(error)).toBeUndefined();
	});
});

describe("nested pipes", () => {
	test("a mounted pipe receives the selected input, and ctx.parent is the state at mount", async () => {
		let parent: unknown;
		let innerPipe: string | undefined;
		const inner = pipe<number, number, { a: number }>("inner")({
			x: (s, ctx) => {
				parent = ctx.parent;
				innerPipe = ctx.pipe;
				return s.input * 10;
			},
		});
		const outer = pipe<number>("outer")(
			{ a: (s) => s.input + 1 },
			{ n: { pipe: inner, from: (s) => s.a } },
			{ out: (s) => s.n },
		);
		expect(await outer.run(1)).toBe(20);
		expect(parent).toEqual({ input: 1, a: 2, n: 20, out: 20 });
		expect(innerPipe).toBe("inner");
	});

	test("the enrich example reads ctx.parent.user.tenant", async () => {
		const outer = pipe<{ id: string; tenant: string }>("outer")(
			{ user: (s) => s.input },
			{ profile: { pipe: enrich, from: (s) => s.user } },
		);
		expect(await outer.run({ id: "abc", tenant: "t" })).toEqual({ score: 3 });
	});

	test("a root run with options.parent feeds ctx.parent", async () => {
		let tenant: string | undefined;
		const p = pipe<number, number, { tenant: string }>("p")({
			a: (s, ctx) => {
				tenant = ctx.parent.tenant;
				return s.input;
			},
		});
		await p.run(1, { parent: { tenant: "acme" } });
		expect(tenant).toBe("acme");
		await enrich.run(
			{ id: "ab", tenant: "x" },
			{
				parent: { user: { id: "ab", tenant: "x" } },
			},
		);
	});

	test("a pipe mounted without from receives the whole parent state", async () => {
		const inner = pipe<{ a: number }>("inner")({ x: (s) => s.input.a * 10 });
		const outer = pipe<number>("outer")({ a: (s) => s.input + 1 }, { inner });
		expect(await outer.run(1)).toBe(20);
	});

	test("a nested failure keeps the inner path; a from that throws is phase select", async () => {
		const boom = new Boom("x");
		const inner = pipe<number>("inner")({
			raw: () => {
				throw boom;
			},
		});
		const outer = pipe<number>("outer")({
			profile: { pipe: inner, from: (s) => s.input },
		});
		await expect(outer.run(1)).rejects.toBe(boom);
		expect(failureOf(boom)).toEqual({
			pipe: "outer",
			path: "profile/raw",
			attempt: 1,
			phase: "step",
		});
		const bad = new Boom("from");
		const selecting = pipe<number>("outer")({
			profile: {
				pipe: inner,
				from: (): number => {
					throw bad;
				},
			},
		});
		await expect(selecting.run(1)).rejects.toBe(bad);
		expect(failureOf(bad)?.phase).toBe("select");
		expect(failureOf(bad)?.path).toBe("profile");
	});

	test("an error from an inner pipe.run called inside a step is re-marked with the outer path", async () => {
		const boom = new Boom("x");
		const inner = pipe<number>("inner")({
			deep: () => {
				throw boom;
			},
		});
		const outer = pipe<number>("outer")({
			call: (s) => inner.run(s.input),
		});
		await expect(outer.run(1)).rejects.toBe(boom);
		expect(failureOf(boom)).toEqual({
			pipe: "outer",
			path: "call",
			attempt: 1,
			phase: "step",
		});
	});

	test("a timeout of an inner step bubbles through the parent unchanged", async () => {
		const clock = manualClock();
		const { sink, types } = recordingSink();
		const pay = pipe<unknown>("pay")({
			auth: { run: () => new Promise<number>(() => {}), timeout: 100 },
		});
		const outer = pipe<number>("outer")({ pay });
		const running = rejection(
			execute(compiledOf(outer), 1, { clock }, { sink }),
		);
		await clock.advance(100);
		const error = await running;
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "timeout",
			details: { path: "pay/auth" },
		});
		expect(types()).toContain("end pay/auth timeout");
		expect(types()).toContain("end pay error");
	});
});

describe("strategy and when", () => {
	const payment = (method: string, calls: string[] = []) =>
		loose("p")(
			{ method: () => method },
			{
				payment: {
					strategy: (s: { method: string }) => s.method,
					cases: {
						pix: () => {
							calls.push("pix");
							return "paid by pix";
						},
						card: () => {
							calls.push("card");
							return "paid by card";
						},
					},
					otherwise: () => "manual",
				},
			},
		);

	test("strategy runs the chosen case and stores its output under the strategy key", async () => {
		const calls: string[] = [];
		expect(await payment("card", calls).run()).toBe("paid by card");
		expect(calls).toEqual(["card"]);
	});

	test("strategy uses otherwise for unknown keys and prototype keys", async () => {
		expect(await payment("boleto").run()).toBe("manual");
		expect(await payment("toString").run()).toBe("manual");
	});

	test("strategy without a match throws EsteiraError unmatched-case with phase choice", async () => {
		const p = loose("p")({
			payment: { strategy: () => "zzz", cases: { a: () => 1 } },
		});
		const error = await rejection(p.run());
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "unmatched-case",
			details: { path: "payment", key: "zzz" },
		});
		expect(failureOf(error)).toEqual({
			pipe: "p",
			path: "payment",
			attempt: 1,
			phase: "choice",
		});
	});

	test("a strategy case can be a pipe", async () => {
		const pay = pipe<number>("pay")(
			{ auth: (s) => s.input > 0 },
			{ capture: (s) => (s.auth ? "ok" : "no") },
		);
		const p = pipe<number>("p")({
			payment: {
				strategy: () => "card" as const,
				cases: { card: { pipe: pay, from: (s) => s.input } },
			},
		});
		const { sink, types } = recordingSink();
		expect(await execute(compiledOf(p), 1, {}, { sink })).toBe("ok");
		expect(types()).toContain("end payment:card/auth ok");
		expect(types()).toContain("end payment:card ok");
	});

	test("the selector receives ctx, and its errors are phase choice", async () => {
		let path: string | undefined;
		const p = loose("p")({
			s: {
				strategy: (_s: unknown, ctx: Context<unknown>) => {
					path = ctx.path;
					return "a";
				},
				cases: { a: () => 1 },
			},
		});
		expect(await p.run()).toBe(1);
		expect(path).toBe("s");
		const boom = new Boom("x");
		const failing = loose("p")({
			s: {
				strategy: () => {
					throw boom;
				},
				cases: { a: () => 1 },
			},
		});
		await expect(failing.run()).rejects.toBe(boom);
		expect(failureOf(boom)?.phase).toBe("choice");
	});

	test("when true runs the node; when false stores undefined under the key", async () => {
		let state: unknown;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{ yes: { when: (s) => s.a > 0, then: (s) => s.a * 2 } },
			{ no: { when: (s) => s.a < 0, then: () => "never" } },
			{
				end: (s) => {
					state = { ...s };
					return s.yes;
				},
			},
		);
		expect(await p.run(2)).toBe(4);
		expect(state).toEqual({ input: 2, a: 2, yes: 4, no: undefined });
		expect(Object.hasOwn(state as object, "no")).toBe(true);
	});

	test("a when target can be a pipe, and predicate errors are phase choice", async () => {
		const inner = pipe<number>("inner")({ x: (s) => s.input + 100 });
		const p = pipe<number>("p")({
			r: { when: () => true, then: { pipe: inner, from: (s) => s.input } },
		});
		expect(await p.run(1)).toBe(101);
		const boom = new Boom("x");
		const failing = pipe<number>("p")({
			r: {
				when: (): boolean => {
					throw boom;
				},
				then: () => 1,
			},
		});
		await expect(failing.run(1)).rejects.toBe(boom);
		expect(failureOf(boom)?.phase).toBe("choice");
	});
});

describe("external abort", () => {
	test("abort between nodes stops before the next node", async () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		let ran = false;
		const p = pipe<number>("p")(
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
		const error = await rejection(p.run(1, { signal: controller.signal }));
		expect(error).toBe(reason);
		expect(ran).toBe(false);
		expect(failureOf(reason)).toEqual({
			pipe: "p",
			path: "b",
			attempt: 1,
			phase: "abort",
		});
	});

	test("an already aborted signal rejects without running any step", async () => {
		let ran = false;
		const reason = new Boom("before");
		const { sink, types } = recordingSink();
		const p = pipe<number>("p")({
			a: () => {
				ran = true;
				return 1;
			},
		});
		await expect(
			execute(
				compiledOf(p),
				1,
				{ signal: AbortSignal.abort(reason) },
				{ sink },
			),
		).rejects.toBe(reason);
		expect(ran).toBe(false);
		expect(types()).toEqual(["run:start", "run:end"]);
		const end = recordingSink();
		await execute(
			compiledOf(p),
			1,
			{ signal: AbortSignal.abort(reason) },
			{ sink: end.sink },
		).catch(() => {});
		expect(end.events[1]).toMatchObject({ type: "run:end", status: "aborted" });
	});

	test("ctx.signal is the run signal", async () => {
		const controller = new AbortController();
		const signals: AbortSignal[] = [];
		const p = pipe<number>("p")(
			{
				a: (s, ctx) => {
					signals.push(ctx.signal);
					return s.input;
				},
			},
			{
				b: (s, ...rest: unknown[]) => {
					signals.push((rest[0] as Context<unknown>).signal);
					return s.a;
				},
			},
		);
		await p.run(1, { signal: controller.signal });
		expect(signals).toEqual([controller.signal, controller.signal]);
	});

	test("a step that resolves after abort keeps its value; the next node does not run", async () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		const { sink, events } = recordingSink();
		let ran = false;
		const p = pipe<number>("p")(
			{
				a: async () => {
					controller.abort(reason);
					return 7;
				},
			},
			{
				b: () => {
					ran = true;
					return 1;
				},
			},
		);
		await expect(
			execute(compiledOf(p), 1, { signal: controller.signal }, { sink }),
		).rejects.toBe(reason);
		expect(ran).toBe(false);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: "node:end",
				path: "a",
				status: "ok",
				output: 7,
			}),
		);
	});
});

describe("fast path", () => {
	test("never calls clock.now without sink or trail", async () => {
		const clock = countingClock();
		const inner = pipe<number>("inner")({ x: (s) => s.input });
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{ b: { pipe: inner, from: (s) => s.a } },
			{ c: { strategy: () => "x" as const, cases: { x: () => 1 } } },
			{ d: { when: () => true, then: (s) => s.c } },
			{ parallel: { e: (s) => s.d, f: async () => 2 } },
		);
		expect(await p.run(1, { clock })).toEqual({ e: 1, f: 2 });
		expect(clock.calls).toBe(0);
	});

	test("functions without a ctx parameter share one ctx per level", async () => {
		const seen: Context<unknown>[] = [];
		const p = pipe<number>("p")(
			{
				a: (s, ...rest: unknown[]) => {
					seen.push(rest[0] as Context<unknown>);
					return s.input;
				},
			},
			{
				b: (s, ...rest: unknown[]) => {
					seen.push(rest[0] as Context<unknown>);
					return s.a;
				},
			},
		);
		await p.run(1);
		expect(seen[0]).toBe(seen[1] as Context<unknown>);
		expect(seen[0]?.path).toBe("b");
	});

	test("functions that declare ctx get a fresh one", async () => {
		const seen: Context<unknown>[] = [];
		const p = pipe<number>("p")(
			{
				a: (s, ctx) => {
					seen.push(ctx);
					return s.input;
				},
			},
			{
				b: (s, ctx) => {
					seen.push(ctx);
					return s.a;
				},
			},
		);
		await p.run(1);
		expect(seen[0]).not.toBe(seen[1] as Context<unknown>);
		expect(seen.map((c) => c.path)).toEqual(["a", "b"]);
	});
});

describe("internal hooks", () => {
	const checkoutInput = { userId: "abc" };

	test("emits run, node and choice events in order", async () => {
		const { sink, types } = recordingSink();
		await execute(compiledOf(makeCheckout()), checkoutInput, {}, { sink });
		const all = types();
		const open = all.indexOf("start (profile+orders)");
		const close = all.indexOf("end (profile+orders) ok");
		// Inside the group, branches interleave; each branch keeps its own order.
		const group = all.slice(open + 1, close);
		const profile = [
			"start profile",
			"start profile/raw",
			"end profile/raw ok",
			"start profile/profile",
			"end profile/profile ok",
			"end profile ok",
		];
		expect(group.filter((t) => t.includes("profile"))).toEqual(profile);
		expect(group.filter((t) => t.includes("orders"))).toEqual([
			"start orders",
			"end orders ok",
		]);
		expect(group).toHaveLength(8);
		expect([...all.slice(0, open + 1), ...all.slice(close)]).toEqual([
			"run:start",
			"start user",
			"end user ok",
			"start (profile+orders)",
			"end (profile+orders) ok",
			"start review",
			"end review ok",
			"start payment",
			"choice payment card",
			"end payment:pix skipped",
			"start payment:card",
			"start payment:card/auth",
			"end payment:card/auth ok",
			"start payment:card/capture",
			"end payment:card/capture ok",
			"end payment:card ok",
			"end payment ok",
			"start receipt",
			"end receipt ok",
			"run:end",
		]);
	});

	test("node:start carries the raw state and node:end the raw output", async () => {
		const { sink, events } = recordingSink();
		const p = pipe<number>("p")({ a: (s) => ({ v: s.input }) });
		await execute(compiledOf(p), 1, {}, { sink });
		expect(events[1]).toMatchObject({
			type: "node:start",
			path: "a",
			name: "a",
			kind: "step",
			attempt: 1,
			input: { input: 1, a: { v: 1 } },
		});
		expect(events[2]).toMatchObject({
			type: "node:end",
			status: "ok",
			attempt: 1,
			output: { v: 1 },
		});
		expect(events[0]).toMatchObject({
			type: "run:start",
			pipe: "p",
			mode: "async",
			resumed: false,
		});
	});

	test("node:end error carries the error, and run:end too", async () => {
		const boom = new Boom("x");
		const { sink, events } = recordingSink();
		const p = pipe<number>("p")({
			a: () => {
				throw boom;
			},
		});
		await execute(compiledOf(p), 1, {}, { sink }).catch(() => {});
		expect(events[2]).toMatchObject({
			type: "node:end",
			status: "error",
			error: boom,
		});
		expect(events[3]).toMatchObject({
			type: "run:end",
			status: "error",
			error: boom,
		});
		expect("output" in (events[2] as object)).toBe(false);
	});

	test("strategy emits node:choice and skipped for the other cases before the chosen case runs", async () => {
		const { sink, types } = recordingSink();
		const p = loose("p")({
			s: {
				strategy: () => "b",
				cases: { a: () => 1, b: () => 2, c: () => 3 },
				otherwise: () => 4,
			},
		});
		await execute(compiledOf(p as never), 1, {}, { sink });
		expect(types()).toEqual([
			"run:start",
			"start s",
			"choice s b",
			"end s:a skipped",
			"end s:c skipped",
			"end s:otherwise skipped",
			"start s:b",
			"end s:b ok",
			"end s ok",
			"run:end",
		]);
	});

	test("when false emits start and end skipped", async () => {
		const { sink, types, events } = recordingSink();
		const p = pipe<number>("p")({ w: { when: () => false, then: () => 1 } });
		await execute(compiledOf(p), 1, {}, { sink });
		expect(types()).toEqual([
			"run:start",
			"start w",
			"end w skipped",
			"run:end",
		]);
		expect(events[2]).toMatchObject({ attempt: 1 });
	});

	test("retry emits node:start per attempt, node:retry between, one node:end", async () => {
		const { sink, types, events } = recordingSink();
		let n = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => {
					if (++n < 3) throw new Boom(`try ${n}`);
					return n;
				},
				retry: { times: 3 },
			},
		});
		expect(await execute(compiledOf(p), 1, {}, { sink })).toBe(3);
		expect(types()).toEqual([
			"run:start",
			"start a",
			"retry a 1",
			"start a",
			"retry a 2",
			"start a",
			"end a ok",
			"run:end",
		]);
		expect(
			events
				.filter((e) => e.type === "node:start")
				.map((e) => e.type === "node:start" && e.attempt),
		).toEqual([1, 2, 3]);
		expect(events[6]).toMatchObject({ attempt: 3 });
	});

	test("durations come from the injected clock", async () => {
		const clock = manualClock(1000);
		const { sink, events } = recordingSink();
		const p = pipe<number>("p")({
			a: () => clock.sleep(30).then(() => 1),
		});
		const running = execute(compiledOf(p), 1, { clock }, { sink });
		await clock.advance(30);
		await running;
		expect(events[2]).toMatchObject({
			type: "node:end",
			duration: 30,
			at: 1030,
		});
		expect(events[3]).toMatchObject({ type: "run:end", duration: 30 });
	});

	test("the sink receives the compiled node, the replacement when replaced", async () => {
		const { sink, nodes } = recordingSink();
		const p = pipe<number>("p")({ a: (s) => s.input }, { b: (s) => s.a });
		const c = compiledOf(p);
		const fn = () => 9;
		await execute(c, 1, { replace: { b: fn } }, { sink });
		expect(nodes[0]).toBeUndefined();
		expect(nodes[1]).toBe(c.byPath.get("a"));
		expect((nodes[3] as FnStep | undefined)?.fn).toBe(fn);
		expect(nodes[3]?.path).toBe("b");
	});

	test("replace swaps nodes by path, nested and strategy cases included", async () => {
		const p = makeCheckout();
		const out = await p.run(checkoutInput, {
			replace: {
				"profile/raw": () => ({ n: 99, t: "x" }),
				"payment:card": () => ({ ok: false }),
				receipt: (s: { profile: { score: number }; payment: unknown }) => ({
					id: `${s.profile.score} ${JSON.stringify(s.payment)}`,
				}),
			},
		});
		expect(out).toEqual({ id: '99 {"ok":false}' });
	});

	test("replace with an unknown path rejects before run:start", async () => {
		const { sink, events } = recordingSink();
		const p = pipe<number>("p")({ a: (s) => s.input });
		await expect(
			execute(compiledOf(p), 1, { replace: { zz: () => 1 } }, { sink }),
		).rejects.toBeInstanceOf(TypeError);
		expect(events).toEqual([]);
	});

	test("startAt begins at a top-level step with the given state, without mutating it", async () => {
		const calls: string[] = [];
		const p = pipe<number, number>("p")(
			{
				a: (s) => {
					calls.push("a");
					return s.input + 1;
				},
			},
			{
				b: (s) => {
					calls.push("b");
					return s.a * 10;
				},
			},
			{ c: (s) => s.b + 1 },
		);
		const state = { input: 1, a: 5 };
		expect(
			await execute(compiledOf(p), 1, {}, { startAt: { path: "b", state } }),
		).toBe(51);
		expect(calls).toEqual(["b"]);
		expect(state).toEqual({ input: 1, a: 5 });
		expect(await p.runFrom("c", { input: 1, a: 1, b: 2 })).toBe(3);
	});

	test("startAt on a parallel branch runs the whole group; a nested path is refused", async () => {
		const calls: string[] = [];
		const inner = pipe<number>("inner")({ raw: (s) => s.input });
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				parallel: {
					x: (s) => {
						calls.push("x");
						return s.a + 1;
					},
					y: (s) => {
						calls.push("y");
						return s.a + 2;
					},
				},
			},
			{ z: { pipe: inner, from: (s) => s.x + s.y } },
		);
		const c = compiledOf(p);
		expect(
			await execute(
				c,
				0,
				{},
				{
					startAt: { path: "y", state: { input: 0, a: 10, y: -1 } },
				},
			),
		).toBe(23);
		expect(calls).toEqual(["x", "y"]);
		await expect(
			execute(c, 0, {}, { startAt: { path: "z/raw", state: { input: 0 } } }),
		).rejects.toBeInstanceOf(RangeError);
	});

	test("gate is awaited before each node and skipped for restored nodes and unchosen cases", async () => {
		const gated: string[] = [];
		const hold = deferred<void>();
		const calls: string[] = [];
		const p = loose("p")(
			{ a: () => calls.push("a") },
			{ b: () => calls.push("b") },
			{
				s: {
					strategy: () => "x",
					cases: { x: () => calls.push("x"), y: () => calls.push("y") },
				},
			},
		);
		const internal: Internal = {
			restored: new Map([["a", 1]]),
			gate: (node) => {
				gated.push(node.path);
				if (node.path === "b") return hold.promise;
			},
		};
		const running = execute(compiledOf(p as never), 0, {}, internal);
		await tick();
		expect(gated).toEqual(["b"]);
		expect(calls).toEqual([]);
		hold.resolve();
		await running;
		expect(gated).toEqual(["b", "s", "s:x"]);
		expect(calls).toEqual(["b", "x"]);
	});

	test("trail lists ended nodes with status, duration, attempts and choice; ctx.trail is live", async () => {
		const clock = manualClock();
		let trail: unknown;
		let n = 0;
		const p = loose("p")(
			{ a: () => clock.sleep(5).then(() => 1) },
			{
				b: {
					run: () => {
						if (++n < 2) throw new Boom("again");
						return 2;
					},
					retry: { times: 1 },
				},
			},
			{ s: { strategy: () => "k", cases: { k: () => 3, j: () => 4 } } },
			{
				t: (_s: unknown, ctx: Context<unknown>) => {
					trail = ctx.trail;
					return ctx.trail.length;
				},
			},
		);
		const running = p.run(0, { clock });
		await clock.advance(5);
		expect(await running).toBe(5);
		expect(trail).toEqual([
			{ path: "a", status: "ok", duration: 5, attempts: 1 },
			{ path: "b", status: "ok", duration: 0, attempts: 2 },
			{ path: "s:j", status: "skipped", duration: 0, attempts: 0 },
			{ path: "s:k", status: "ok", duration: 0, attempts: 1 },
			{ path: "s", status: "ok", duration: 0, attempts: 1, choice: "k" },
			{ path: "t", status: "ok", duration: 0, attempts: 1 },
		]);
	});

	test("ctx.trail stays empty when nobody observes and no function declares ctx", async () => {
		let trail: unknown;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: (s, ...rest: unknown[]) => {
					trail = (rest[0] as Context<unknown>).trail;
					return s.a;
				},
			},
		);
		await p.run(1);
		expect(trail).toBe(EMPTY_TRAIL);
	});

	test("choices keep a strategy case and a when without calling selector or predicate", async () => {
		const { sink, types } = recordingSink();
		let called = false;
		const p = loose("p")(
			{
				s: {
					strategy: () => {
						called = true;
						return "a";
					},
					cases: { a: () => "A", b: () => "B" },
				},
			},
			{
				w: {
					when: () => {
						called = true;
						return false;
					},
					then: (s: { s: string }) => `${s.s}!`,
				},
			},
		);
		const out = await execute(
			compiledOf(p as never),
			0,
			{},
			{
				sink,
				choices: new Map([
					["s", "b"],
					["w", "then"],
				]),
			},
		);
		expect(out).toBe("B!");
		expect(called).toBe(false);
		expect(types()).toContain("choice s b");
	});
});

describe("restore and checkpoint", () => {
	test("restored nodes are skipped with node:end restored and their value enters the state", async () => {
		const { sink, events, types } = recordingSink();
		let ran = false;
		const p = pipe<number>("p")(
			{
				a: (s) => {
					ran = true;
					return s.input;
				},
			},
			{ b: (s) => s.a + 1 },
		);
		const out = await execute(
			compiledOf(p),
			0,
			{},
			{
				sink,
				restored: new Map([["a", 10]]),
				resumed: true,
			},
		);
		expect(out).toBe(11);
		expect(ran).toBe(false);
		expect(types()).toEqual([
			"run:start",
			"end a restored",
			"start b",
			"end b ok",
			"run:end",
		]);
		expect(events[0]).toMatchObject({ resumed: true });
		expect(events[1]).toMatchObject({ attempt: 0, duration: 0, output: 10 });
	});

	test("restored works at nested paths", async () => {
		const calls: string[] = [];
		const inner = pipe<number>("inner")(
			{
				raw: (s) => {
					calls.push("raw");
					return s.input;
				},
			},
			{
				profile: (s) => {
					calls.push("profile");
					return s.raw * 2;
				},
			},
		);
		const p = pipe<number>("p")({
			profile: { pipe: inner, from: (s) => s.input },
		});
		expect(
			await execute(
				compiledOf(p),
				1,
				{},
				{
					restored: new Map([["profile/raw", 21]]),
				},
			),
		).toBe(42);
		expect(calls).toEqual(["profile"]);
	});

	test("a partly completed parallel keeps restored branches and reruns the others", async () => {
		const calls: string[] = [];
		const p = pipe<number>("p")({
			parallel: {
				x: () => {
					calls.push("x");
					return 1;
				},
				y: () => {
					calls.push("y");
					return 2;
				},
				z: () => {
					calls.push("z");
					return 3;
				},
			},
			concurrency: 1,
		});
		const out = await execute(
			compiledOf(p),
			0,
			{},
			{
				restored: new Map([["y", 20]]),
			},
		);
		expect(out).toEqual({ x: 1, y: 20, z: 3 });
		expect(Object.keys(out as object)).toEqual(["x", "y", "z"]);
		expect(calls).toEqual(["x", "z"]);
	});

	test("checkpoint runs after each completed named step, at every level, with the outputs so far", async () => {
		const completed: string[] = [];
		let last: Map<string, unknown> | undefined;
		await execute(
			compiledOf(makeCheckout()),
			{ userId: "abc" },
			{},
			{
				restored: new Map([["user", { id: "abc", tenant: "t" }]]),
				checkpoint: (point) => {
					completed.push(point.completed);
					last = new Map(point.outputs);
					expect(point.runId).toBeString();
					expect(point.input).toEqual({ userId: "abc" });
					return point.completed;
				},
			},
		);
		expect(completed).toEqual([
			"profile/raw",
			"orders",
			"profile/profile",
			"profile",
			"review",
			"payment:card/auth",
			"payment:card/capture",
			"payment",
			"receipt",
		]);
		expect([...(last?.keys() ?? [])].sort()).toEqual(
			[
				"user",
				"profile/raw",
				"orders",
				"profile/profile",
				"profile",
				"review",
				"payment:card/auth",
				"payment:card/capture",
				"payment",
				"receipt",
			].sort(),
		);
	});

	test("a skipped when enters the outputs without its own checkpoint call", async () => {
		const completed: string[] = [];
		let outputs: ReadonlyMap<string, unknown> | undefined;
		const p = pipe<number>("p")(
			{ w: { when: () => false, then: () => 1 } },
			{ b: () => 2 },
		);
		await execute(
			compiledOf(p),
			0,
			{},
			{
				checkpoint: (point) => {
					completed.push(point.completed);
					outputs = new Map(point.outputs);
				},
			},
		);
		expect(completed).toEqual(["b"]);
		expect(outputs?.has("w")).toBe(true);
		expect(outputs?.get("w")).toBeUndefined();
	});

	test("checkpoint is awaited before the next node", async () => {
		const hold = deferred<void>();
		const calls: string[] = [];
		const p = pipe<number>("p")(
			{ a: () => calls.push("a") },
			{ b: () => calls.push("b") },
		);
		const running = execute(
			compiledOf(p),
			0,
			{},
			{
				checkpoint: (point) =>
					point.completed === "a" ? hold.promise : undefined,
			},
		);
		await tick();
		expect(calls).toEqual(["a"]);
		hold.resolve();
		await running;
		expect(calls).toEqual(["a", "b"]);
	});

	test("checkpoint calls are serialized across parallel branches", async () => {
		const first = deferred<void>();
		const seen: { completed: string; size: number }[] = [];
		let pending = 0;
		let overlap = false;
		const p = pipe<number>("p")({
			parallel: { x: async () => 1, y: async () => 2 },
		});
		const running = execute(
			compiledOf(p),
			0,
			{},
			{
				checkpoint: async (point) => {
					if (pending > 0) overlap = true;
					pending++;
					const size = point.outputs.size;
					if (point.completed === "x") await first.promise;
					seen.push({ completed: point.completed, size: point.outputs.size });
					expect(point.outputs.size).toBe(size);
					pending--;
				},
			},
		);
		await tick();
		expect(seen).toEqual([]);
		first.resolve();
		await running;
		expect(overlap).toBe(false);
		expect(seen).toEqual([
			{ completed: "x", size: 1 },
			{ completed: "y", size: 2 },
		]);
	});

	test("a checkpoint that throws stops the run: phase snapshot, path of the completed node, previous snapshot", async () => {
		const boom = new Boom("disk full");
		const calls: string[] = [];
		const inner = pipe<unknown>("inner")({ c: () => calls.push("c") });
		const p = pipe<number>("p")(
			{ a: () => calls.push("a") },
			{ b: { run: inner, retry: { times: 3 } } },
			{ d: () => calls.push("d") },
		);
		const { sink, types } = recordingSink();
		const error = await rejection(
			execute(
				compiledOf(p),
				0,
				{},
				{
					sink,
					checkpoint: (point) => {
						if (point.completed === "b/c") throw boom;
						return `after ${point.completed}`;
					},
				},
			),
		);
		expect(error).toBe(boom);
		expect(calls).toEqual(["a", "c"]);
		expect(failureOf(boom)).toEqual({
			pipe: "p",
			path: "b/c",
			attempt: 1,
			phase: "snapshot",
			snapshot: "after a",
		});
		expect(types()).toContain("end b/c ok");
		expect(types()).toContain("end b error");
		expect(types().filter((t) => t === "start b")).toHaveLength(1);
	});

	test("a step failure carries the last snapshot in failureOf", async () => {
		const boom = new Boom("x");
		const p = pipe<number>("p")(
			{ a: () => 1 },
			{
				b: () => {
					throw boom;
				},
			},
		);
		await execute(
			compiledOf(p),
			0,
			{},
			{
				checkpoint: (point) => ({ at: point.completed }),
			},
		).catch(() => {});
		expect(failureOf(boom)?.snapshot).toEqual({ at: "a" });
	});

	test("a retried step(pipe) ignores restored children on attempt 2 and clears their outputs", async () => {
		const calls: string[] = [];
		let n = 0;
		const inner = pipe<unknown>("inner")(
			{
				x: () => {
					calls.push("x");
					return "x";
				},
			},
			{
				y: () => {
					calls.push("y");
					if (++n === 1) throw new Boom("first");
					return "y";
				},
			},
		);
		const p = pipe<number>("p")({ b: { run: inner, retry: { times: 1 } } });
		const sizes: string[][] = [];
		const out = await execute(
			compiledOf(p),
			0,
			{},
			{
				restored: new Map([["b/x", "restored x"]]),
				checkpoint: (point) => {
					sizes.push([...point.outputs.keys()]);
				},
			},
		);
		expect(out).toBe("y");
		expect(calls).toEqual(["y", "x", "y"]);
		expect(sizes).toEqual([["b/x"], ["b/x", "b/y"], ["b/x", "b/y", "b"]]);
	});
});

describe("timing outside the fast path (one microtask per node, as the promise-based walk)", () => {
	const observed = { observers: [() => {}] };
	const steps = (name: string, log: string[]) =>
		pipe<number>(name)(
			{ a: () => log.push(`${name}.a`) },
			{ b: () => log.push(`${name}.b`) },
			{ c: () => log.push(`${name}.c`) },
		);

	test("an abort right after run() stops before the second node", async () => {
		const log: string[] = [];
		const ac = new AbortController();
		const events: string[] = [];
		const running = steps("x", log).run(1, {
			signal: ac.signal,
			observers: [(e) => events.push(e.type)],
		});
		ac.abort(new Error("stop"));
		await expect(running).rejects.toThrow("stop");
		expect(log).toEqual(["x.a"]);
		expect(events).toEqual(["run:start", "node:start", "node:end", "run:end"]);
	});

	test("only run:start and the first node:start reach the observers before run() returns", async () => {
		const events: string[] = [];
		const running = steps("x", []).run(1, {
			observers: [(e) => events.push(e.type)],
		});
		expect(events).toEqual(["run:start", "node:start"]);
		await running;
		expect(events).toHaveLength(8);
	});

	test("two observed runs interleave node by node", async () => {
		const log: string[] = [];
		await Promise.all([
			steps("q", log).run(1, observed),
			steps("r", log).run(1, observed),
		]);
		expect(log).toEqual(["q.a", "r.a", "q.b", "r.b", "q.c", "r.c"]);
	});

	test("an abort right after run() stops after a nested pipe, also without observers", async () => {
		const log: string[] = [];
		const ac = new AbortController();
		const outer = pipe<number>("n")(
			{ a: () => log.push("n.a") },
			{ sub: { pipe: steps("s", log), from: (s) => s.input } },
			{ z: () => log.push("n.z") },
		);
		const running = outer.run(1, { signal: ac.signal });
		ac.abort(new Error("stop"));
		await expect(running).rejects.toThrow("stop");
		expect(log).toEqual(["n.a", "s.a", "s.b", "s.c"]);
	});

	test("the fast path of plain sync steps stays synchronous", async () => {
		const log: string[] = [];
		const q = steps("q", log).run(1);
		expect(log).toEqual(["q.a", "q.b", "q.c"]);
		await Promise.all([q, steps("r", log).run(1)]);
		expect(log).toEqual(["q.a", "q.b", "q.c", "r.a", "r.b", "r.c"]);
	});
});
