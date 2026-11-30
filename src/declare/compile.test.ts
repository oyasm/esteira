import { describe, expect, test } from "bun:test";
import { makeCheckout, order, pay } from "../checkout.fixtures";
import { pipe } from "../compose";
import { EsteiraError } from "../domain/errors";
import type {
	FnStep,
	ParallelNode,
	PipeNode,
	StrategyNode,
	TargetStep,
	WhenNode,
} from "../domain/node";
import { compileNode, declarationError, validateName } from "./compile";
import { compiledOf } from "./pipe";

const code = (fn: () => unknown) => {
	try {
		fn();
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "declaration")
			return { code: error.details.code, path: error.details.path };
		throw error;
	}
	throw new Error("did not throw");
};

describe("names", () => {
	test("accepts plain names", () => {
		for (const name of ["a", "user", "user_id", "a-b", "a.b", "é", "x1"])
			validateName(name, "p", "step");
	});
	test("rejects / : + ( ) with invalid-name", () => {
		for (const name of ["a/b", "a:b", "a+b", "a(b", "a)b"]) {
			expect(code(() => validateName(name, "p", "step")).code).toBe(
				"invalid-name",
			);
		}
	});
	test("rejects names starting with $ or ~, and the empty name", () => {
		for (const name of ["$a", "~a", ""])
			expect(code(() => validateName(name, "p", "step")).code).toBe(
				"invalid-name",
			);
	});
	test("rejects input, parallel, __proto__, constructor and prototype as step names with reserved-name", () => {
		for (const name of [
			"input",
			"parallel",
			"__proto__",
			"constructor",
			"prototype",
		]) {
			expect(code(() => validateName(name, "p", "step")).code).toBe(
				"reserved-name",
			);
		}
	});
	test("accepts input and parallel as case names", () => {
		validateName("input", "p", "case");
		validateName("parallel", "p", "case");
		expect(code(() => validateName("__proto__", "p", "case")).code).toBe(
			"reserved-name",
		);
	});
});

describe("tree", () => {
	test("compiles the checkout example into the expected paths", () => {
		const c = compiledOf(makeCheckout());
		expect([...c.byPath.keys()]).toEqual([
			"",
			"user",
			"(profile+orders)",
			"profile",
			"profile/raw",
			"profile/profile",
			"orders",
			"review",
			"payment",
			"payment:pix",
			"payment:card",
			"payment:card/auth",
			"payment:card/capture",
			"receipt",
		]);
		expect(c.name).toBe("checkout");
		expect(c.mode).toBe("async");
		expect(c.root).toMatchObject({
			kind: "pipe",
			name: "checkout",
			path: "",
			mode: "async",
		});
		expect(c.root.pipe).toBeUndefined();
	});

	test("byPath keeps the outer node of { run: pipe } and when; the inner is its target", () => {
		const c = compiledOf(makeCheckout());
		const card = c.byPath.get("payment:card") as TargetStep;
		expect(card.kind).toBe("step");
		expect(card.options).toEqual({
			retry: { times: 3, delay: 200 },
			timeout: 2000,
		});
		expect(card.target).toMatchObject({
			kind: "pipe",
			name: "card",
			path: "payment:card",
			pipe: "pay",
		});
		expect(typeof card.target?.select).toBe("function");
		const review = c.byPath.get("review") as WhenNode;
		expect(review.kind).toBe("when");
		expect(typeof review.predicate).toBe("function");
		expect(review.target).toMatchObject({
			kind: "step",
			name: "review",
			path: "review",
		});
	});

	test("strategy cases use step:case and otherwise uses step:otherwise", () => {
		const c = compiledOf(
			pipe<string>("s")({
				z: {
					strategy: (s) => s.input,
					cases: { a: () => 1, input: () => 2 },
					otherwise: () => 3,
				},
			}),
		);
		const z = c.byPath.get("z") as StrategyNode;
		expect(z.kind).toBe("strategy");
		expect(Object.keys(z.cases ?? {})).toEqual(["a", "input"]);
		expect(z.cases?.a).toMatchObject({ name: "a", path: "z:a" });
		expect(z.otherwise).toMatchObject({
			name: "otherwise",
			path: "z:otherwise",
		});
		expect(c.byPath.get("z:otherwise")).toBe(z.otherwise);
	});

	test("a pipe mounted twice is compiled under each prefix", () => {
		const c = compiledOf(
			pipe<number>("twice")(
				{ a: { pipe: pay, from: () => order } },
				{ b: { pipe: pay, from: () => order } },
			),
		);
		expect(c.byPath.has("a/auth")).toBe(true);
		expect(c.byPath.has("b/capture")).toBe(true);
		expect((c.byPath.get("a/auth") as FnStep | undefined)?.fn).toBe(
			(c.byPath.get("b/auth") as FnStep).fn,
		);
	});

	test("parallel group name and path join the branch keys in declaration order", () => {
		const c = compiledOf(
			pipe<number>("p")(
				{ x: () => 1 },
				{ parallel: { b: () => 1, a: () => 2 } },
			),
		);
		const group = c.root.stages?.[1] as ParallelNode;
		expect(group).toMatchObject({
			kind: "parallel",
			name: "(b+a)",
			path: "(b+a)",
		});
		expect(group.stages?.map((n) => n.path)).toEqual(["b", "a"]);
		expect(group.concurrency).toBeUndefined();
	});

	test("inserting a step keeps the paths of the others", () => {
		const one = compiledOf(
			pipe<number>("p")(
				{ a: () => 1 },
				{ c: { pipe: pay, from: () => order } },
			),
		);
		const two = compiledOf(
			pipe<number>("p")(
				{ a: () => 1 },
				{ b: () => 2 },
				{ c: { pipe: pay, from: () => order } },
			),
		);
		for (const path of one.byPath.keys())
			expect(two.byPath.has(path)).toBe(true);
	});

	test("mode: nested pipe nodes take their own mode; other nodes take the enclosing mode", () => {
		const inner = pipe.sync<number>("inner")({ x: (s) => s.input });
		const c = compiledOf(
			pipe<number>("outer")(
				{ a: { pipe: inner, from: (s) => s.input } },
				{ b: { run: { pipe: inner, from: (s) => s.input } } },
			),
		);
		expect(c.byPath.get("a")?.mode).toBe("sync");
		expect(c.byPath.get("a/x")?.mode).toBe("sync");
		expect(c.byPath.get("b")?.mode).toBe("async");
		expect((c.byPath.get("b") as TargetStep | undefined)?.target?.mode).toBe(
			"sync",
		);
	});

	test("compile keeps the identity of user functions", () => {
		const fn = (s: { input: number }) => s.input;
		const from = (s: { input: number }) => ({
			method: "pix" as const,
			total: s.input,
		});
		const sel = () => "a";
		const pred = () => true;
		const encode = (v: number) => String(v);
		const decode = (x: string) => Number(x);
		const when = () => true;
		const c = compiledOf(
			pipe<number>("ids")(
				{ a: fn },
				{ b: { pipe: pay, from } },
				{ c: { strategy: sel, cases: { a: () => 1 }, otherwise: () => 2 } },
				{ d: { when: pred, then: () => 1 } },
				{ e: { run: () => 1, encode, decode, retry: { times: 1, when } } },
			),
		);
		expect((c.byPath.get("a") as FnStep | undefined)?.fn).toBe(fn as never);
		expect((c.byPath.get("b") as PipeNode | undefined)?.select).toBe(
			from as never,
		);
		expect((c.byPath.get("c") as StrategyNode | undefined)?.selector).toBe(sel);
		expect((c.byPath.get("d") as WhenNode | undefined)?.predicate).toBe(pred);
		const e = (c.byPath.get("e") as FnStep | undefined)?.options;
		expect(e?.encode).toBe(encode as never);
		expect(e?.decode).toBe(decode as never);
		expect(e?.retry?.when).toBe(when);
	});

	test("codec is unfolded into encode and decode", () => {
		const encode = (v: Date) => v.getTime();
		const decode = (x: number) => new Date(x);
		const c = compiledOf(
			pipe<number>("codec")({
				a: {
					run: () => new Date(),
					codec: { encode, decode },
					snapshot: false,
				},
			}),
		);
		expect((c.byPath.get("a") as FnStep | undefined)?.options).toEqual({
			encode,
			decode,
			snapshot: false,
		} as never);
	});

	test("a pipe placed directly or mounted without from has no select", () => {
		const whole = pipe<{ input: number }>("whole")({ x: (s) => s.input.input });
		const c = compiledOf(
			pipe<number>("p")({ a: whole }, { b: { pipe: whole } }),
		);
		for (const path of ["a", "b"]) {
			const node = c.byPath.get(path);
			if (node?.kind !== "pipe") throw new Error(`no pipe node at ${path}`);
			expect(node).toMatchObject({ pipe: "whole" });
			expect("select" in node).toBe(false);
		}
	});

	test("compiled nodes are frozen", () => {
		const c = compiledOf(makeCheckout());
		expect(Object.isFrozen(c.root)).toBe(true);
		expect(Object.isFrozen(c.byPath.get("payment:card"))).toBe(true);
	});

	test("compileNode compiles a replacement at a path with the same validation", () => {
		const node = compileNode(
			{ pipe: pay, from: () => order },
			{ name: "card", path: "payment:card", mode: "async" },
		);
		if (node.kind !== "pipe") throw new Error("expected a pipe node");
		expect(node.stages?.map((n) => n.path)).toEqual([
			"payment:card/auth",
			"payment:card/capture",
		]);
		expect(
			code(() =>
				compileNode(async () => 1, { name: "a", path: "a", mode: "sync" }),
			).code,
		).toBe("async-in-sync");
		expect(
			code(() => compileNode(42, { name: "a", path: "a", mode: "async" })),
		).toEqual({ code: "invalid-node", path: "a" });
	});

	test('EsteiraError "declaration" has name, code, pipe and path, and is instanceof Error', () => {
		const error = declarationError("duplicate-name", "the step name is used", {
			pipe: "p",
			path: "a",
		});
		expect(error).toBeInstanceOf(Error);
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error.name).toBe("EsteiraError");
		expect(error.code).toBe("declaration");
		expect(error.details).toEqual({
			code: "duplicate-name",
			pipe: "p",
			path: "a",
		});
		expect(error.message).toBe(
			'esteira: the step name is used (pipe "p" at "a")',
		);
	});
});
