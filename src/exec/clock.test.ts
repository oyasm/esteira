import { describe, expect, test } from "bun:test";
import { manualClock, systemClock } from "./clock";

describe("systemClock", () => {
	test("now is close to Date.now", () => {
		expect(Math.abs(systemClock.now() - Date.now())).toBeLessThan(50);
	});

	test("sleep resolves", async () => {
		await expect(systemClock.sleep(1)).resolves.toBeUndefined();
	});

	test("sleep rejects with the reason as soon as the signal aborts", async () => {
		const controller = new AbortController();
		const reason = new Error("stop");
		const started = Date.now();
		const sleeping = systemClock.sleep(10_000, controller.signal);
		controller.abort(reason);
		await expect(sleeping).rejects.toBe(reason);
		expect(Date.now() - started).toBeLessThan(1000);
	});

	test("sleep with an aborted signal rejects at once", async () => {
		const reason = new Error("already");
		await expect(
			systemClock.sleep(10_000, AbortSignal.abort(reason)),
		).rejects.toBe(reason);
	});
});

describe("manualClock", () => {
	test("starts at the given time and advances", async () => {
		const clock = manualClock(100);
		expect(clock.now()).toBe(100);
		await clock.advance(50);
		expect(clock.now()).toBe(150);
		expect(manualClock().now()).toBe(0);
	});

	test("fires sleepers in due order, including one created inside the window", async () => {
		const clock = manualClock();
		const fired: string[] = [];
		clock.sleep(30).then(() => fired.push(`a@${clock.now()}`));
		clock.sleep(10).then(async () => {
			fired.push(`b@${clock.now()}`);
			await clock.sleep(5);
			fired.push(`c@${clock.now()}`);
		});
		expect(clock.pending).toBe(2);
		await clock.advance(30);
		expect(fired).toEqual(["b@10", "c@15", "a@30"]);
		expect(clock.pending).toBe(0);
		expect(clock.now()).toBe(30);
	});

	test("a sleeper past the window keeps waiting", async () => {
		const clock = manualClock();
		let done = false;
		clock.sleep(200).then(() => {
			done = true;
		});
		await clock.advance(199);
		expect(done).toBe(false);
		await clock.advance(1);
		expect(done).toBe(true);
	});

	test("abort removes the sleeper and rejects with the reason", async () => {
		const clock = manualClock();
		const controller = new AbortController();
		const reason = new Error("stop");
		const sleeping = clock.sleep(100, controller.signal);
		expect(clock.pending).toBe(1);
		controller.abort(reason);
		await expect(sleeping).rejects.toBe(reason);
		expect(clock.pending).toBe(0);
		await expect(clock.sleep(1, AbortSignal.abort(reason))).rejects.toBe(
			reason,
		);
		expect(clock.pending).toBe(0);
	});

	test("runAll fires everything and leaves now at the last due time", async () => {
		const clock = manualClock(5);
		const fired: number[] = [];
		clock.sleep(100).then(() => fired.push(clock.now()));
		clock.sleep(0).then(() => fired.push(clock.now()));
		clock.sleep(40).then(() => fired.push(clock.now()));
		await clock.runAll();
		expect(fired).toEqual([5, 45, 105]);
		expect(clock.now()).toBe(105);
		expect(clock.pending).toBe(0);
	});

	test("uses no real timers", async () => {
		const real = globalThis.setTimeout;
		let calls = 0;
		globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
			calls++;
			return real(...args);
		}) as typeof setTimeout;
		try {
			const clock = manualClock();
			const sleeping = clock.sleep(10);
			await clock.advance(10);
			await sleeping;
			await clock.runAll();
		} finally {
			globalThis.setTimeout = real;
		}
		expect(calls).toBe(0);
	});

	test("advance rejects a negative time", async () => {
		await expect(manualClock().advance(-1)).rejects.toBeInstanceOf(RangeError);
	});
});
