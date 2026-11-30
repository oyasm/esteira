import { describe, expect, test } from "bun:test";
import {
	eventStoreContract,
	runStoreContract,
	schedulerContract,
} from "./contract";
import { manualScheduler } from "./manual-scheduler";
import { memoryEvents, memoryStore } from "./memory-store";

eventStoreContract(memoryEvents, { describe, test, expect });
runStoreContract(memoryStore, { describe, test, expect });
schedulerContract(manualScheduler, { describe, test, expect });

describe("memoryEvents", () => {
	test("read skips the first `after` events and gives copies", async () => {
		const events = memoryEvents();
		await events.append("r", [
			{ type: "node:start", runId: "r", path: "a", kind: "step" } as never,
		]);
		await events.append("r", [{ type: "run:end", runId: "r" } as never]);
		expect(await events.read("r")).toHaveLength(2);
		expect((await events.read("r", 1)).map((e) => e.type)).toEqual(["run:end"]);
		expect(await events.read("none")).toEqual([]);
		const read = await events.read("r");
		read.pop();
		expect(await events.read("r")).toHaveLength(2);
	});
});

describe("manualScheduler", () => {
	test("fireDue delivers due jobs, and again on a second call", async () => {
		const scheduler = manualScheduler();
		await scheduler.schedule({ at: 5, runId: "a", reason: "deadline" });
		await scheduler.schedule({ at: 50, runId: "b", reason: "deadline" });
		const fired: string[] = [];
		const engine = {
			fire: async (job: { runId: string }) => {
				fired.push(job.runId);
				return undefined;
			},
		};
		await scheduler.fireDue(engine, 10);
		await scheduler.fireDue(engine, 10);
		expect(fired).toEqual(["a", "a"]);
	});
});
