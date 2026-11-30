import type { StateAt } from "@esteira/core";
import { describe, expect, test } from "vitest";
import { makeCheckout, services } from "./checkout";

describe("runFrom and replace", () => {
	test('runFrom("payment", state) skips earlier steps', async () => {
		let lookedUp = 0;
		const checkout = makeCheckout({
			...services,
			findUser: async (id) => {
				lookedUp++;
				return { id, tenant: "acme" };
			},
		});
		const state: StateAt<typeof checkout, "payment"> = {
			input: { userId: "u9" },
			user: { id: "u9", tenant: "acme" },
			profile: { score: 90 },
			orders: { method: "pix", total: 3 },
			review: undefined,
		};
		const out = await checkout.runFrom("payment", state);
		expect(out).toEqual({ receipt: "u9:pix-1" });
		expect(lookedUp).toBe(0);
	});

	test("replace swaps a nested node by path", async () => {
		const checkout = makeCheckout({
			...services,
			fetchOrders: async () => ({ method: "card", total: 7 }),
		});
		const out = await checkout.run(
			{ userId: "u1" },
			{ replace: { "payment:card/capture": () => ({ id: "fake-capture" }) } },
		);
		expect(out).toEqual({ receipt: "u1:fake-capture" });
	});
});
