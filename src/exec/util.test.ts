import { describe, expect, test } from "bun:test";
import { isThenable, newRunId } from "./util";

describe("util", () => {
	test("isThenable", () => {
		expect(isThenable(Promise.resolve())).toBe(true);
		expect(isThenable({ then: () => {} })).toBe(true);
		expect(isThenable(null)).toBe(false);
		expect(isThenable(1)).toBe(false);
		expect(isThenable({ then: 1 })).toBe(false);
	});

	test("newRunId gives distinct ids, with and without crypto.randomUUID", () => {
		const ids = new Set(Array.from({ length: 1000 }, () => newRunId()));
		expect(ids.size).toBe(1000);
		const crypto = globalThis.crypto;
		const saved = crypto.randomUUID;
		Object.defineProperty(crypto, "randomUUID", {
			value: undefined,
			configurable: true,
			writable: true,
		});
		try {
			const fallback = new Set(Array.from({ length: 1000 }, () => newRunId()));
			expect(fallback.size).toBe(1000);
		} finally {
			Object.defineProperty(crypto, "randomUUID", {
				value: saved,
				configurable: true,
				writable: true,
			});
		}
	});
});
