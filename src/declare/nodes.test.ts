import { describe, expect, test } from "bun:test";
import { order, pay } from "../checkout.fixtures";
import { pipe } from "../compose";
import {
	codec,
	DEF,
	isPlainObject,
	pipeDefOf,
	refOf,
	setRef,
	shapeOf,
} from "./nodes";
import { compiledOf } from "./pipe";

describe("shapeOf", () => {
	test("recognizes nodes by key", () => {
		expect(shapeOf(() => 1)).toBe("function");
		expect(shapeOf(pay)).toBe("pipe");
		expect(shapeOf({ pipe: pay })).toBe("mount");
		expect(shapeOf({ pipe: pay, from: () => 1 })).toBe("mount");
		expect(shapeOf({ run: () => 1, retry: { times: 1 } })).toBe("run");
		expect(shapeOf({ when: () => true, run: () => 1 })).toBe("when");
		expect(shapeOf({ when: () => true, then: () => 1 })).toMatchObject({
			code: "invalid-node",
		});
		expect(
			shapeOf({ strategy: () => "a", cases: {}, otherwise: () => 1 }),
		).toBe("strategy");
	});

	test("a pipe is recognized before its run method", () => {
		expect("run" in pay).toBe(true);
		expect(shapeOf(pay)).toBe("pipe");
	});

	test("rejects values that are not nodes", () => {
		for (const value of [
			1,
			"a",
			null,
			undefined,
			[],
			new Date(),
			{},
			{ foo: 1 },
		]) {
			expect(shapeOf(value)).toMatchObject({ code: "invalid-node" });
		}
		expect(shapeOf({ run: () => 1, then: () => 1 })).toMatchObject({
			code: "invalid-option",
		});
		expect(
			shapeOf({ run: () => 1, when: () => true, then: () => 1 }),
		).toMatchObject({
			code: "invalid-node",
		});
	});
});

describe("helpers", () => {
	test("codec returns a frozen { encode, decode } and checks its arguments", () => {
		const encode = (v: Date) => v.getTime();
		const decode = (x: number) => new Date(x);
		const c = codec(encode, decode);
		expect(c).toEqual({ encode, decode });
		expect(Object.isFrozen(c)).toBe(true);
		expect(() => codec(1 as never, decode)).toThrow(TypeError);
	});

	test("setRef returns a new frozen node with ref and leaves the original unchanged", () => {
		const fn = () => 1;
		const marked = setRef(fn, "one") as unknown as { run: typeof fn };
		expect(marked.run).toBe(fn);
		expect(refOf(marked)).toBe("one");
		expect(refOf(fn)).toBeUndefined();
		const node = { when: () => true, run: fn };
		const copy = setRef(node, "w");
		expect(copy).not.toBe(node);
		expect(copy).toEqual(node);
		expect(Object.isFrozen(copy)).toBe(true);
		expect(refOf(node)).toBeUndefined();
		const mounted = setRef(pay, "pay") as unknown as { pipe: unknown };
		expect(mounted.pipe).toBe(pay);
	});

	test("ref is carried to the compiled node", () => {
		const p = pipe<number>("refs")(
			{ a: setRef(() => 1, "one") },
			{ b: setRef({ pipe: pay, from: () => order }, "pay") },
		);
		const c = compiledOf(p);
		expect(c.byPath.get("a")?.ref).toBe("one");
		expect(c.byPath.get("b")?.ref).toBe("pay");
	});

	test("pipeDefOf recognizes pipes only", () => {
		const def = pipeDefOf(pay);
		expect(def?.kind).toBe("pipe");
		expect(def?.name).toBe("pay");
		expect(def?.stages.map((s) => s.kind)).toEqual(["step", "step"]);
		expect(pipeDefOf({ [DEF]: { kind: "step" } })).toBeUndefined();
		expect(pipeDefOf(() => 1)).toBeUndefined();
		expect(pipeDefOf(null)).toBeUndefined();
	});

	test("isPlainObject accepts literals and null-prototype objects only", () => {
		expect(isPlainObject({})).toBe(true);
		expect(isPlainObject(Object.create(null))).toBe(true);
		expect(isPlainObject([])).toBe(false);
		expect(isPlainObject(new Map())).toBe(false);
		expect(isPlainObject(null)).toBe(false);
	});
});
