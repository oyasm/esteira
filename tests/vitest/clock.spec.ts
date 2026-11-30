import { EsteiraError, failureOf } from "@esteira/core";
import { manualClock, recordEvents } from "@esteira/core/testing";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CardDeclined, makeCheckout, services } from "./checkout";

const card = {
	...services,
	fetchOrders: async () => ({ method: "card" as const, total: 7 }),
};

describe("manual clock", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	test("retry with delay under a manual clock", async () => {
		const clock = manualClock();
		let attempts = 0;
		const checkout = makeCheckout({
			...card,
			capture: async () => {
				attempts++;
				if (attempts < 3) throw new CardDeclined("try again");
				return { id: "card-ok" };
			},
		});
		const rec = recordEvents();
		const run = checkout.run({ userId: "u1" }, { clock, observers: [rec] });

		await clock.advance(0);
		expect(attempts).toBe(1);
		await clock.advance(199);
		expect(attempts).toBe(1);
		await clock.advance(1);
		expect(attempts).toBe(2);
		await clock.runAll();

		expect(await run).toEqual({ receipt: "u1:card-ok" });
		expect(rec.of("node:retry").map((e) => e.attempt)).toEqual([1, 2]);
	});

	test("timeout under a manual clock", async () => {
		const clock = manualClock();
		const checkout = makeCheckout({
			...card,
			capture: () => new Promise(() => {}), // never settles
		});
		const run = checkout.run({ userId: "u1" }, { clock });
		const caught = run.catch((error: unknown) => error);
		await clock.runAll();
		const error = await caught;
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({ code: "timeout" });
		expect(failureOf(error)?.path).toBe("payment:card");
		expect(clock.pending).toBe(0);
	});

	test("manual clock still works with vi.useFakeTimers()", async () => {
		vi.useFakeTimers();
		const clock = manualClock();
		let attempts = 0;
		const checkout = makeCheckout({
			...card,
			capture: async () => {
				attempts++;
				if (attempts < 2) throw new CardDeclined("once");
				return { id: "card-ok" };
			},
		});
		const run = checkout.run({ userId: "u1" }, { clock });
		await clock.runAll();
		expect(await run).toEqual({ receipt: "u1:card-ok" });
	});
});
