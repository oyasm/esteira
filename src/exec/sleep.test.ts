/** { sleep: { for } | { until } }: a durable sleep, which suspends and completes on a resume once due. */
import { describe, expect, test } from "bun:test";
import { compiledOf } from "../declare/pipe";
import type { EsteiraError } from "../domain/errors";
import { versionOf } from "../domain/version";
import { pipe } from "../index";
import { manualClock } from "../testing";

describe("sleep", () => {
	test("suspends with its wake time; a resume before it suspends again, after it completes", async () => {
		const clock = manualClock(1_000);
		const p = pipe<number>("cool")(
			{ wait: { sleep: { for: 500 } } },
			{ after: (s) => ({ woke: s.wait, n: s.input }) },
		);
		const started = await p.start(7, { clock });
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		expect(started.waits).toEqual([
			{ path: "wait", token: expect.any(String), until: 1_500 },
		]);
		await clock.advance(1_200 - clock.now());
		const again = await p
			.resume(started.snapshot, { clock })
			.catch((e: unknown) => e);
		expect((again as EsteiraError).code).toBe("suspended");
		const waits = (again as EsteiraError<"suspended">).details.waits;
		expect(waits).toEqual(started.waits);
		await clock.advance(1_600 - clock.now());
		expect(await p.resume(started.snapshot, { clock })).toEqual({
			woke: 1_600,
			n: 7,
		});
	});

	test("until reads the state; a Date is its time", async () => {
		const clock = manualClock(0);
		const p = pipe<{ due: Date }>("due")({
			at: { sleep: { until: (s) => s.input.due } },
		});
		const started = await p.start({ due: new Date(5_000) }, { clock });
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		expect(started.waits[0]?.until).toBe(5_000);
	});

	test("a signal wakes it early, with the time it woke up", async () => {
		const clock = manualClock(0);
		const p = pipe("early")({ nap: { sleep: { for: 10_000 } } });
		const started = await p.start(undefined, { clock });
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		await clock.advance(10 - clock.now());
		expect(
			await p.resume(started.snapshot, { clock, signals: { nap: null } }),
		).toBe(10);
	});

	test("works in a sync pipe", async () => {
		const clock = manualClock(0);
		const p = pipe.sync("sync")({ nap: { sleep: { for: 5 } } });
		const started = p.start(undefined, { clock });
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		await clock.advance(5 - clock.now());
		expect(p.resume(started.snapshot, { clock })).toBe(5);
	});

	test("the declaration checks its body, and the version tells it from a wait", () => {
		expect(() => pipe("bad")({ a: { sleep: {} as never } })).toThrow(
			"sleep must be { for: ms } or { until: (state) => time }",
		);
		expect(() => pipe("bad")({ a: { sleep: { for: -1 } } })).toThrow(
			"sleep.for must be a number of ms >= 0",
		);
		const sleep = pipe("v")({ a: { sleep: { for: 1 } } });
		const wait = pipe("v")({ a: { wait: {} } });
		expect(versionOf(compiledOf(sleep))).not.toBe(versionOf(compiledOf(wait)));
	});

	test("an until that gives no time fails the node", async () => {
		const p = pipe("nan")({ a: { sleep: { until: () => Number.NaN } } });
		await expect(p.run(undefined)).rejects.toThrow("must give a time");
	});
});
