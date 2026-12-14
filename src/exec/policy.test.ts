import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import type { PipeEvent, StepOptions } from "../types";
import { manualClock } from "./clock";
import { execute } from "./driver-async";
import type { Sink } from "./hooks";
import { policyOf } from "./policy";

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

describe("retry", () => {
	test("runs times + 1 attempts and succeeds on the last", async () => {
		const attempts: number[] = [];
		const p = pipe<number>("p")({
			a: {
				run: (_s, ctx) => {
					attempts.push(ctx.attempt);
					if (ctx.attempt < 3) throw new Boom("again");
					return "done";
				},
				retry: { times: 2 },
			},
		});
		expect(await p.run(0)).toBe("done");
		expect(attempts).toEqual([1, 2, 3]);
	});

	test("gives up after times + 1 and rethrows the last error", async () => {
		const errors: Boom[] = [];
		const p = pipe<number>("p")({
			a: {
				run: (): number => {
					const error = new Boom(`#${errors.length + 1}`);
					errors.push(error);
					throw error;
				},
				retry: { times: 2 },
			},
		});
		const last = await p.run(0).catch((error) => error);
		expect(errors).toHaveLength(3);
		expect(last).toBe(errors[2]);
		expect(failureOf(last)).toEqual({
			pipe: "p",
			path: "a",
			attempt: 3,
			phase: "step",
		});
	});

	test("retry.when false stops at once", async () => {
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: (): number => {
					calls++;
					throw new Boom("fatal");
				},
				retry: { times: 5, when: (error) => !(error instanceof Boom) },
			},
		});
		await expect(p.run(0)).rejects.toBeInstanceOf(Boom);
		expect(calls).toBe(1);
	});

	test("a number delay waits on the clock", async () => {
		const clock = manualClock();
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => {
					if (++calls === 1) throw new Boom("first");
					return calls;
				},
				retry: { times: 1, delay: 200 },
			},
		});
		const running = p.run(0, { clock });
		await tick();
		expect(calls).toBe(1);
		expect(clock.pending).toBe(1);
		await clock.advance(199);
		expect(calls).toBe(1);
		await clock.advance(1);
		expect(await running).toBe(2);
	});

	test("a delay function receives the failed attempt, and node:retry reports the delay", async () => {
		const clock = manualClock();
		const asked: number[] = [];
		const { sink, events } = recordingSink();
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => {
					if (++calls < 3) throw new Boom("again");
					return calls;
				},
				retry: {
					times: 2,
					delay: (attempt) => {
						asked.push(attempt);
						return attempt * 10;
					},
				},
			},
		});
		const running = execute(compiledOf(p), 0, { clock }, { sink });
		await clock.runAll();
		expect(await running).toBe(3);
		expect(asked).toEqual([1, 2]);
		const retries = events.filter((e) => e.type === "node:retry");
		expect(
			retries.map((e) => e.type === "node:retry" && [e.attempt, e.delay]),
		).toEqual([
			[1, 10],
			[2, 20],
		]);
		expect(clock.now()).toBe(30);
	});

	test("no retry after an external abort", async () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: (_s, ctx) => {
					calls++;
					controller.abort(reason);
					throw ctx.signal.reason;
				},
				retry: { times: 3 },
			},
		});
		await expect(p.run(0, { signal: controller.signal })).rejects.toBe(reason);
		expect(calls).toBe(1);
		expect(failureOf(reason)?.phase).toBe("abort");
	});

	test("an abort during the retry delay rejects with the reason and cancels the sleep", async () => {
		const clock = manualClock();
		const controller = new AbortController();
		const reason = new Boom("stop");
		const { sink, types } = recordingSink();
		const p = pipe<number>("p")({
			a: {
				run: (): number => {
					throw new Boom("fail");
				},
				retry: { times: 1, delay: 500 },
			},
		});
		const running = execute(
			compiledOf(p),
			0,
			{ clock, signal: controller.signal },
			{ sink },
		);
		await tick();
		expect(clock.pending).toBe(1);
		controller.abort(reason);
		await expect(running).rejects.toBe(reason);
		expect(clock.pending).toBe(0);
		expect(failureOf(reason)).toMatchObject({ path: "a", phase: "abort" });
		expect(types()).toEqual([
			"run:start",
			"start a",
			"retry a 1",
			"end a aborted",
			"run:end",
		]);
	});
});

describe("timeout", () => {
	test("rejects with EsteiraError timeout without waiting for the step", async () => {
		const clock = manualClock();
		const { sink, types, events } = recordingSink();
		const p = pipe<number>("p")({
			a: { run: () => new Promise<number>(() => {}), timeout: 2000 },
		});
		const running = execute(compiledOf(p), 0, { clock }, { sink });
		const caught = running.catch((error) => error);
		await clock.advance(2000);
		const error = await caught;
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "timeout",
			details: { path: "a", timeout: 2000 },
		});
		expect(failureOf(error)).toEqual({
			pipe: "p",
			path: "a",
			attempt: 1,
			phase: "step",
		});
		expect(types()).toEqual([
			"run:start",
			"start a",
			"end a timeout",
			"run:end",
		]);
		expect(events[2]).toMatchObject({ duration: 2000, error });
		expect(events[3]).toMatchObject({ status: "error" });
	});

	test("aborts ctx.signal with the timeout error as reason", async () => {
		const clock = manualClock();
		let signal: AbortSignal | undefined;
		const p = pipe<number>("p")({
			a: {
				run: (_s, ctx) => {
					signal = ctx.signal;
					return new Promise<number>(() => {});
				},
				timeout: 100,
			},
		});
		const caught = p.run(0, { clock }).catch((error) => error);
		await clock.advance(100);
		const error = await caught;
		expect(signal?.aborted).toBe(true);
		expect(signal?.reason).toBe(error);
	});

	test("the timer is released when the step finishes first", async () => {
		const clock = manualClock();
		const p = pipe<number>("p")({
			a: { run: async () => 1, timeout: 100 },
		});
		expect(await p.run(0, { clock })).toBe(1);
		expect(clock.pending).toBe(0);
	});

	test("a timeout counts as a failed attempt and is retried", async () => {
		const clock = manualClock();
		const { sink, types } = recordingSink();
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () =>
					++calls === 1
						? new Promise<number>(() => {})
						: Promise.resolve(calls),
				retry: { times: 1 },
				timeout: 100,
			},
		});
		const running = execute(compiledOf(p), 0, { clock }, { sink });
		await clock.advance(100);
		expect(await running).toBe(2);
		expect(types()).toEqual([
			"run:start",
			"start a",
			"retry a 1",
			"start a",
			"end a ok",
			"run:end",
		]);
	});

	test("the late result of a timed-out attempt is dropped and a late rejection is handled", async () => {
		const clock = manualClock();
		const late = deferred<number>();
		const lateFail = deferred<number>();
		let calls = 0;
		const p = pipe<number>("p")(
			{
				a: {
					run: () => (++calls === 1 ? late.promise : Promise.resolve(10)),
					retry: { times: 1 },
					timeout: 50,
				},
			},
			{ b: { run: () => lateFail.promise, timeout: 50 } },
		);
		const caught = p.run(0, { clock }).catch((error) => error);
		await clock.advance(50);
		late.resolve(99);
		await clock.advance(50);
		lateFail.reject(new Boom("late"));
		await tick();
		await tick();
		expect(await caught).toMatchObject({ code: "timeout" });
	});

	test("a timed-out nested pipe ends its active children as aborted", async () => {
		const clock = manualClock();
		const { sink, types } = recordingSink();
		const inner = pipe<unknown>("inner")(
			{ slow: () => new Promise<number>(() => {}) },
			{ after: () => 1 },
		);
		const p = pipe<number>("p")({ n: { run: inner, timeout: 10 } });
		const caught = execute(compiledOf(p), 0, { clock }, { sink }).catch(
			(error) => error,
		);
		await clock.advance(10);
		await caught;
		expect(types()).toEqual([
			"run:start",
			"start n",
			"start n/slow",
			"end n/slow aborted",
			"end n timeout",
			"run:end",
		]);
	});
});

describe("retry of a nested pipe", () => {
	test("step(pipe, { retry }) restarts the nested pipe with a clean state", async () => {
		const seen: string[][] = [];
		let second = 0;
		const inner = pipe<number>("inner")(
			{
				first: (s) => {
					seen.push(Object.keys(s));
					return s.input;
				},
			},
			{
				second: (s) => {
					if (++second === 1) throw new Boom("once");
					return s.first + 1;
				},
			},
		);
		const p = pipe<number>("p")({
			part: { run: { pipe: inner, from: (s) => s.input }, retry: { times: 1 } },
		});
		expect(await p.run(1)).toBe(2);
		expect(seen).toEqual([["input"], ["input"]]);
	});
});

describe("policyOf", () => {
	test("caches per options object and returns undefined without retry and timeout", () => {
		const options: StepOptions = { retry: { times: 2, delay: 5 } };
		const policy = policyOf(options);
		expect(policy).toBe(policyOf(options) as never);
		expect(policy?.times).toBe(2);
		expect(policy?.delay(1)).toBe(5);
		expect(policy?.timeout).toBeUndefined();
		expect(policyOf({ timeout: 10 })?.times).toBe(0);
		expect(policyOf({ capture: false })).toBeUndefined();
		expect(policyOf(undefined)).toBeUndefined();
		expect(policyOf({ retry: { times: 1 } })?.delay(1)).toBe(0);
	});
});

describe("timeout with settle", () => {
	test("the retry waits until the timed-out attempt settles", async () => {
		const clock = manualClock();
		const first = deferred<number>();
		const { sink, types } = recordingSink();
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => (++calls === 1 ? first.promise : Promise.resolve(calls)),
				retry: { times: 1 },
				timeout: { ms: 100, settle: true },
			},
		});
		const running = execute(compiledOf(p), 0, { clock }, { sink });
		await clock.advance(100);
		await tick();
		expect(calls).toBe(1);
		expect(types()).toEqual(["run:start", "start a"]);
		first.resolve(-1);
		expect(await running).toBe(2);
		expect(calls).toBe(2);
		expect(types()).toEqual([
			"run:start",
			"start a",
			"retry a 1",
			"start a",
			"end a ok",
			"run:end",
		]);
	});

	test("a timed-out attempt that rejects also lets the retry start", async () => {
		const clock = manualClock();
		const first = deferred<number>();
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => (++calls === 1 ? first.promise : Promise.resolve(calls)),
				retry: { times: 1, delay: 50 },
				timeout: { ms: 100, settle: true },
			},
		});
		const running = p.run(0, { clock });
		await clock.advance(100);
		await tick();
		expect(calls).toBe(1);
		first.reject(new Boom("late"));
		await tick();
		expect(calls).toBe(1);
		await clock.advance(50);
		expect(await running).toBe(2);
	});

	test("without a retry the run rejects at once, as without settle", async () => {
		const clock = manualClock();
		const hung = deferred<number>();
		const p = pipe<number>("p")({
			a: { run: () => hung.promise, timeout: { ms: 100, settle: true } },
		});
		const caught = p.run(0, { clock }).catch((error) => error);
		await clock.advance(100);
		expect(await caught).toMatchObject({
			code: "timeout",
			details: { path: "a", timeout: 100 },
		});
		hung.resolve(1);
		await tick();
	});

	test("an abort of the run does not wait for the hung attempt", async () => {
		const clock = manualClock();
		const controller = new AbortController();
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => {
					calls++;
					return new Promise<number>(() => {});
				},
				retry: { times: 3 },
				timeout: { ms: 100, settle: true },
			},
		});
		const caught = p
			.run(0, { clock, signal: controller.signal })
			.catch((error) => error);
		await clock.advance(100);
		await tick();
		controller.abort(new Boom("stop"));
		const error = await caught;
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toBe(1);
		expect(failureOf(error)?.phase).toBe("abort");
	});

	test("policyOf keeps settle; the object form without settle is a plain timeout", () => {
		expect(policyOf({ timeout: 5, timeoutSettle: true })?.settle).toBe(true);
		const plain = pipe<number>("p")({
			a: { run: async () => 1, timeout: { ms: 5 } },
		});
		const node = compiledOf(plain).byPath.get("a") as { options?: StepOptions };
		expect(node.options).toEqual({ timeout: 5 });
	});

	test("invalid object forms and sync pipes are declaration errors", () => {
		const declare = (timeout: unknown, mode: "async" | "sync" = "async") => {
			const make = (mode === "sync" ? pipe.sync : pipe) as unknown as (
				n: string,
			) => (...s: unknown[]) => unknown;
			try {
				make("p")({ a: { run: () => 1, timeout } });
			} catch (error) {
				if (error instanceof EsteiraError && error.code === "declaration")
					return error.details.code;
				throw error;
			}
			return "ok";
		};
		expect(declare({ ms: 0 })).toBe("invalid-option");
		expect(declare({ ms: 10, settle: false })).toBe("invalid-option");
		expect(declare({ ms: 10, other: 1 })).toBe("invalid-option");
		expect(declare({ ms: 10, settle: true })).toBe("ok");
		expect(declare({ ms: 10, settle: true }, "sync")).toBe("sync-timeout");
	});
});
