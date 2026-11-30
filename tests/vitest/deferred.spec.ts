import { describe, expect, test } from "vitest";
import { deferred } from "../../src/testing/deferred";

describe("deferred", () => {
	test("stops a step until the test lets it go", async () => {
		const gate = deferred<number>();
		const waiting = gate.promise.then((n) => n + 1);
		expect(gate.settled).toBe(false);
		gate.resolve(41);
		expect(await waiting).toBe(42);
		expect(gate.settled).toBe(true);
	});
});
