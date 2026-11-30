import { monitor, renderTree } from "@esteira/core/observe";
import { manualClock } from "@esteira/core/testing";
import { describe, expect, test } from "vitest";
import { CardDeclined, makeCheckout, services } from "./checkout";

describe("renderTree", () => {
	test("renderTree after a failed run", async () => {
		const clock = manualClock();
		const checkout = makeCheckout({
			...services,
			fetchOrders: async () => ({ method: "card", total: 7 }),
			capture: async () => {
				throw new CardDeclined("insufficient funds");
			},
		});
		const live = monitor();
		const run = checkout
			.run({ userId: "u1" }, { observers: [live], runId: "r1", clock })
			.catch((error: unknown) => error);
		await clock.runAll();
		expect(await run).toBeInstanceOf(CardDeclined);

		expect(renderTree(checkout.describe(), live.get("r1"))).toBe(
			[
				"checkout  ✗ error 400ms CardDeclined: insufficient funds",
				"├─ user  ✓ ok 0ms",
				"├─ parallel  concurrency=2  ✓ ok 0ms",
				"│  ├─ profile [pipe]  ✓ ok 0ms",
				"│  │  ├─ raw  ✓ ok 0ms",
				"│  │  └─ profile  ✓ ok 0ms",
				"│  └─ orders  ✓ ok 0ms",
				"├─ review [when]  – skipped",
				"├─ payment [strategy]  ✗ error 400ms → card CardDeclined: insufficient funds",
				"│  ├─ pix  – skipped",
				"│  └─ card [pipe]  retry=2 timeout=2000ms  ✗ error 400ms attempts=3 CardDeclined: insufficient funds",
				"│     ├─ auth  ✓ ok 0ms",
				"│     └─ capture  ✗ error 0ms CardDeclined: insufficient funds",
				"└─ receipt  · pending",
			].join("\n"),
		);
	});
});
