import { EsteiraError, type Snapshot } from "@esteira/core";
import { manualClock, recordEvents } from "@esteira/core/testing";
import { describe, expect, test } from "vitest";
import { CardDeclined, makeCheckout, services } from "./checkout";

describe("resume", () => {
	test("resumes a failed run from its JSON snapshot without running completed steps again", async () => {
		let declined = true;
		let lookups = 0;
		const checkout = makeCheckout({
			...services,
			findUser: async (id) => {
				lookups++;
				return { id, tenant: "acme" };
			},
			fetchOrders: async () => ({ method: "card", total: 7 }),
			capture: async () => {
				if (declined) throw new CardDeclined("insufficient funds");
				return { id: "card-ok" };
			},
		});

		let last: Snapshot<typeof checkout> | undefined;
		const clock = manualClock();
		const first = checkout
			.run(
				{ userId: "u1" },
				{
					runId: "r1",
					clock,
					onSnapshot: (snapshot) => {
						last = snapshot;
					},
				},
			)
			.catch((error: unknown) => error);
		await clock.runAll();
		expect(await first).toBeInstanceOf(CardDeclined);
		expect(last?.at).toBe("payment");

		const snapshot = JSON.parse(JSON.stringify(last)) as Snapshot<
			typeof checkout
		>;
		declined = false;
		const rec = recordEvents();
		const out = await checkout.resume(snapshot, { observers: [rec] });

		expect(out).toEqual({ receipt: "u1:card-ok" });
		expect(lookups).toBe(1);
		expect(rec.of("run:start")[0]).toMatchObject({
			runId: "r1",
			resumed: true,
		});
		const restored = rec
			.of("node:end")
			.filter((e) => e.status === "restored")
			.map((e) => e.path);
		expect(restored).toEqual(
			expect.arrayContaining(["user", "profile", "orders", "review"]),
		);
	});

	test("a snapshot of another pipe throws EsteiraError snapshot-mismatch", async () => {
		const checkout = makeCheckout();
		let last: Snapshot<typeof checkout> | undefined;
		await checkout.run(
			{ userId: "u1" },
			{
				onSnapshot: (snapshot) => {
					last = snapshot;
				},
			},
		);
		const other = { ...(last as object), pipe: "other" } as Snapshot<
			typeof checkout
		>;
		await expect(checkout.resume(other)).rejects.toBeInstanceOf(EsteiraError);
		await expect(checkout.resume(other)).rejects.toMatchObject({
			code: "snapshot-mismatch",
			details: { reason: "pipe" },
		});
	});
});
