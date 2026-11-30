/**
 * Starts a few runs so the dashboard has something to show. Layer: dashboard (app)
 */
import type { createEngine } from "@esteira/core/durable";

/** One run of each pipe (the refund stays suspended, the booking ends in error), a second refund and a map. */
export async function seed(
	engine: ReturnType<typeof createEngine>,
): Promise<void> {
	await engine.start("refund", { orderId: "o-1001", amount: 40 });
	await engine.start("refund", { orderId: "o-1002", amount: 12 });
	await engine.start("thumbnails", { images: ["a.png", "b.png", "c.png"] });
	await engine.start("booking", { trip: "LIS-OPO" });
}
