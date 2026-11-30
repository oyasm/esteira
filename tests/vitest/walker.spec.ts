import { walker } from "@esteira/core/testing";
import { describe, expect, test } from "vitest";
import { makeCheckout } from "./checkout";

describe("walker", () => {
	test("walks the checkout step by step", async () => {
		const w = walker(makeCheckout(), { userId: "u1" });

		const user = await w.next();
		expect(user.path).toBe("user");
		expect(user.output).toEqual({ id: "u1", tenant: "acme" });

		const group = await w.next();
		expect(group.path).toBe("(profile+orders)");
		expect(group.output).toEqual({
			profile: { score: 80 },
			orders: { method: "pix", total: 10 },
		});

		expect((await w.next()).path).toBe("review");
		expect((await w.next()).path).toBe("payment");
		const last = await w.next();
		expect(last).toMatchObject({
			path: "receipt",
			done: true,
			output: { receipt: "u1:pix-1" },
		});
	});

	test("until stops before payment", async () => {
		const w = walker(makeCheckout(), { userId: "u1" });
		const pause = await w.until("payment");
		expect(pause.path).toBe("payment");
		expect(w.state.orders).toEqual({ method: "pix", total: 10 });
		expect(w.state.payment).toBeUndefined();
		expect(w.trail.map((entry) => entry.path)).not.toContain("payment");
	});
});
