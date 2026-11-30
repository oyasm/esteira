import { describe, expect, test } from "bun:test";
import type { Description } from "./compile";
import {
	ancestorPaths,
	isWithin,
	kindChain,
	mergedChildren,
	mergedPolicy,
	parentPath,
} from "./tree";

function d(
	kind: Description["kind"],
	path: string,
	children: Description[] = [],
	policy?: Description["policy"],
): Description {
	const out: Description = {
		name: path || "root",
		kind,
		path,
		mode: "async",
		children,
	};
	if (policy) out.policy = policy;
	return out;
}

describe("tree", () => {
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

	test("mergedChildren fuses same-path chains", () => {
		const inner = d("pipe", "card", [d("step", "card/a"), d("step", "card/b")]);
		const whenStep = d("when", "x", [d("step", "x")]);
		const stepPipe = d("step", "card", [inner]);
		const whenPipe = d("when", "card", [inner]);
		expect(mergedChildren(whenStep)).toEqual([]);
		expect(mergedChildren(stepPipe).map((c) => c.path)).toEqual([
			"card/a",
			"card/b",
		]);
		expect(mergedChildren(whenPipe).map((c) => c.path)).toEqual([
			"card/a",
			"card/b",
		]);
		const deep = d("when", "card", [d("step", "card", [inner])]);
		expect(mergedChildren(deep)).toHaveLength(2);
	});

	test("a node with several children, or a child at another path, is not fused", () => {
		const strategy = d("strategy", "pay", [
			d("step", "pay:pix"),
			d("step", "pay:card"),
		]);
		expect(mergedChildren(strategy)).toHaveLength(2);
		const single = d("strategy", "pay", [d("step", "pay:pix")]);
		expect(mergedChildren(single).map((c) => c.path)).toEqual(["pay:pix"]);
		expect(kindChain(single)).toEqual(["strategy"]);
	});

	test("canFuse limits the fusion", () => {
		const target = d("step", "x");
		const w = d("when", "x", [target]);
		const never = () => false;
		expect(mergedChildren(w, never)).toEqual([target]);
		expect(kindChain(w, never)).toEqual(["when"]);
	});

	test("kindChain lists kinds outer to inner", () => {
		const inner = d("pipe", "card", [d("step", "card/a")]);
		expect(kindChain(d("step", "card", [inner]))).toEqual(["step", "pipe"]);
		expect(
			kindChain(d("when", "c", [d("step", "c", [d("pipe", "c")])])),
		).toEqual(["when", "step", "pipe"]);
		expect(kindChain(d("step", "u"))).toEqual(["step"]);
	});

	test("mergedPolicy prefers the outer node", () => {
		const chain = d(
			"step",
			"card",
			[d("pipe", "card", [], { retry: 1, timeout: 500 })],
			{ retry: 3 },
		);
		expect(mergedPolicy(chain)).toEqual({ retry: 3, timeout: 500 });
		expect(mergedPolicy(d("step", "u"))).toBeUndefined();
	});
});
