import { describe, expect, test } from "bun:test";
import {
	ancestorPaths,
	isItemPath,
	isWithin,
	itemIndexOf,
	itemPath,
	levelPrefix,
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

	test("isItemPath matches an item, not what lies below it nor a template", () => {
		expect(isItemPath("items/~3")).toBe(true);
		expect(isItemPath("~0")).toBe(true);
		expect(isItemPath("a/items/~12")).toBe(true);
		expect(isItemPath("items/~3/x")).toBe(false);
		expect(isItemPath("items/~")).toBe(false);
		expect(isItemPath("items")).toBe(false);
	});

	test("itemIndexOf gives the innermost item index", () => {
		expect(itemIndexOf("items/~3")).toBe(3);
		expect(itemIndexOf("a/~1/b/~2/x")).toBe(2);
		expect(itemIndexOf("a/~1/pay:card")).toBe(1);
		expect(itemIndexOf("a/b")).toBeUndefined();
		expect(itemIndexOf("items/~")).toBeUndefined();
	});

	test("levelPrefix gives the level a node runs in", () => {
		expect(levelPrefix("a")).toBe("");
		expect(levelPrefix("sub/a")).toBe("sub");
		expect(levelPrefix("pay:card")).toBe("");
		expect(levelPrefix("sub/pay:card")).toBe("sub");
		expect(levelPrefix("items/~3")).toBe("items/~3");
		expect(levelPrefix("items/~3/x")).toBe("items/~3");
	});
});
