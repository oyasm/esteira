/**
 * The abort contract for external processes: ctx.signal aborts on a timeout, on an abort of the run, on a
 * failing parallel sibling and on a failing map item, and settle makes a retry wait. Layer: exec (tests).
 */
import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { deferred, manualClock } from "../testing";

class Boom extends Error {}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A fake external process: records the signal it was given and whether (and why) it aborted. */
function fakeProcess() {
	const seen = {
		signal: undefined as AbortSignal | undefined,
		aborted: false,
		reason: undefined as unknown,
	};
	const start = (signal: AbortSignal) => {
		seen.signal = signal;
		signal.addEventListener("abort", () => {
			seen.aborted = true;
			seen.reason = signal.reason;
		});
	};
	return { seen, start };
}

describe("abort contract", () => {
	test("the signal aborts when the step times out", async () => {
		const clock = manualClock();
		const proc = fakeProcess();
		const hung = deferred<number>();
		const p = pipe<number>("t")({
			a: {
				run: (_s, ctx) => {
					proc.start(ctx.signal);
					return hung.promise;
				},
				timeout: 100,
			},
		});
		const caught = p.run(0, { clock }).catch((error) => error);
		await tick();
		expect(proc.seen.aborted).toBe(false);
		await clock.advance(100);
		expect(await caught).toMatchObject({ code: "timeout" });
		expect(proc.seen.aborted).toBe(true);
		hung.resolve(1);
		await tick();
	});

	test("the signal aborts when the caller aborts the run", async () => {
		const proc = fakeProcess();
		const controller = new AbortController();
		const started = deferred();
		const hung = deferred<number>();
		const p = pipe<number>("c")({
			a: (_s, ctx) => {
				proc.start(ctx.signal);
				started.resolve();
				return hung.promise;
			},
		});
		const caught = p
			.run(0, { signal: controller.signal })
			.catch((error) => error);
		await started.promise;
		expect(proc.seen.aborted).toBe(false);
		const reason = new Boom("stop");
		controller.abort(reason);
		expect(proc.seen.aborted).toBe(true);
		expect(proc.seen.reason).toBe(reason);
		// cooperative: the run stops between nodes, so a step that ignores the signal still ends normally
		hung.resolve(1);
		expect(await caught).toBe(1);
	});

	test("the signal aborts when a parallel sibling fails", async () => {
		const proc = fakeProcess();
		const hung = deferred<number>();
		const started = deferred();
		const p = pipe<number>("par")({
			parallel: {
				slow: (_s, ctx) => {
					proc.start(ctx.signal);
					started.resolve();
					return hung.promise;
				},
				bad: async () => {
					await started.promise;
					throw new Boom("sibling");
				},
			},
		});
		const error = await p.run(0).catch((e) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(proc.seen.aborted).toBe(true);
		hung.resolve(1);
		await tick();
	});

	test("the signal aborts when another map item fails", async () => {
		const proc = fakeProcess();
		const hung = deferred<number>();
		const started = deferred();
		const p = pipe<number[]>("m")({
			items: {
				map: (s) => s.input,
				run: async (s: { input: number }, ctx) => {
					if (s.input === 1) {
						proc.start(ctx.signal);
						started.resolve();
						return hung.promise;
					}
					await started.promise;
					throw new Boom("item 2");
				},
				concurrency: 2,
			},
		});
		const error = await p.run([1, 2]).catch((e) => e);
		expect(error).toBeInstanceOf(Boom);
		expect(proc.seen.aborted).toBe(true);
		hung.resolve(1);
		await tick();
	});

	test("with settle, the retry starts only after the timed-out attempt settled", async () => {
		const clock = manualClock();
		const first = fakeProcess();
		const exit = deferred<number>();
		let attempts = 0;
		let overlapped = false;
		let firstRunning = false;
		const p = pipe<number>("s")({
			a: {
				run: async (_s, ctx) => {
					attempts++;
					if (attempts === 1) {
						first.start(ctx.signal);
						firstRunning = true;
						try {
							return await exit.promise;
						} finally {
							firstRunning = false;
						}
					}
					overlapped = firstRunning;
					return attempts;
				},
				retry: { times: 1 },
				timeout: { ms: 100, settle: true },
			},
		});
		const running = p.run(0, { clock });
		await clock.advance(100);
		await tick();
		expect(first.seen.aborted).toBe(true);
		expect(attempts).toBe(1);
		// the process takes its time to exit after the abort
		exit.resolve(-1);
		expect(await running).toBe(2);
		expect(attempts).toBe(2);
		expect(overlapped).toBe(false);
	});
});
