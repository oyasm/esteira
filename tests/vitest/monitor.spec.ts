import { monitor } from "@esteira/core/observe";
import { deferred } from "@esteira/core/testing";
import { describe, expect, test } from "vitest";
import { makeCheckout, type Orders, services } from "./checkout";

describe("monitor", () => {
	test("current mid-run with a deferred step", async () => {
		const score = deferred<number>();
		const orders = deferred<Orders>();
		const checkout = makeCheckout({
			...services,
			score: () => score.promise,
			fetchOrders: () => orders.promise,
		});
		const live = monitor();
		const run = checkout.run(
			{ userId: "u1" },
			{ observers: [live], runId: "run-1" },
		);

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(live.current("run-1")).toEqual(["profile/raw", "orders"]);

		orders.resolve({ method: "pix", total: 1 });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(live.current("run-1")).toEqual(["profile/raw"]);

		score.resolve(70);
		await run;
		expect(live.current("run-1")).toEqual([]);
		expect(live.get("run-1")?.status).toBe("ok");
	});
});
