import { describe, expect, test } from "bun:test";
import { deferred } from "./deferred";

describe("deferred", () => {
	test("resolve settles the promise and sets settled", async () => {
		const d = deferred<number>();
		expect(d.settled).toBe(false);
		d.resolve(7);
		expect(d.settled).toBe(true);
		expect(await d.promise).toBe(7);
	});

	test("resolve accepts a promise-like value", async () => {
		const d = deferred<string>();
		d.resolve(Promise.resolve("later"));
		expect(await d.promise).toBe("later");
	});

	test("reject settles with the reason", async () => {
		const d = deferred();
		const reason = new Error("nope");
		d.reject(reason);
		expect(d.settled).toBe(true);
		await expect(d.promise).rejects.toBe(reason);
	});

	test("calls after settling are ignored", async () => {
		const d = deferred<number>();
		d.resolve(1);
		d.resolve(2);
		d.reject(new Error("late"));
		expect(await d.promise).toBe(1);

		const r = deferred<number>();
		const reason = new Error("first");
		r.reject(reason);
		r.resolve(3);
		await expect(r.promise).rejects.toBe(reason);
	});

	test("defaults to a void value", async () => {
		const d = deferred();
		d.resolve();
		expect(await d.promise).toBeUndefined();
	});
});
