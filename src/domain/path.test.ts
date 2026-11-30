import { describe, expect, test } from "bun:test";
import {
	ancestorPaths,
	isWithin,
	itemPath,
	normalizePath,
	parentPath,
} from "./path";

describe("path", () => {
	test('parentPath walks "/" and ":" boundaries', () => {
		expect(parentPath("payment:card/auth")).toBe("payment:card");
		expect(parentPath("payment:card")).toBe("payment");
		expect(parentPath("payment")).toBe("");
		expect(parentPath("")).toBeUndefined();
		expect(parentPath("(profile+orders)")).toBe("");
		expect(parentPath("profile/raw")).toBe("profile");
	});

	test("ancestorPaths excludes self and root", () => {
		expect(ancestorPaths("payment:card/auth")).toEqual([
			"payment:card",
			"payment",
		]);
		expect(ancestorPaths("user")).toEqual([]);
		expect(ancestorPaths("")).toEqual([]);
	});

	test("isWithin matches self, children and cases but not name prefixes", () => {
		expect(isWithin("payment", "payment")).toBe(true);
		expect(isWithin("payment:card", "payment")).toBe(true);
		expect(isWithin("payment:card/auth", "payment")).toBe(true);
		expect(isWithin("profile/raw", "profile")).toBe(true);
		expect(isWithin("payments", "pay")).toBe(false);
		expect(isWithin("pay", "payment")).toBe(false);
		expect(isWithin("anything", "")).toBe(true);
	});

	test("normalizePath turns item segments into the template", () => {
		expect(itemPath("items", 3)).toBe("items/~3");
		expect(normalizePath("items/~3")).toBe("items/~");
		expect(normalizePath("items/~3/x")).toBe("items/~/x");
		expect(normalizePath("a/~12/b/~0:c")).toBe("a/~/b/~:c");
		expect(normalizePath("items/~")).toBe("items/~");
		expect(normalizePath("payment:card/auth")).toBe("payment:card/auth");
		expect(parentPath("items/~3/x")).toBe("items/~3");
	});
});
