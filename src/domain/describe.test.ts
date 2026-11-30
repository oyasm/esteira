import { describe, expect, test } from "bun:test";
import { makeCheckout, order, pay } from "../checkout.fixtures";
import { pipe } from "../declare/pipe";
import type { Description } from "./node";

describe("describe()", () => {
	test("describes the checkout example", () => {
		const step = (name: string, path = name): Description => ({
			name,
			kind: "step",
			path,
			mode: "async",
			children: [],
		});
		const nested = (
			name: string,
			path: string,
			pipeName: string,
			children: Description[],
		): Description => ({
			name,
			kind: "pipe",
			path,
			mode: "async",
			pipe: pipeName,
			children,
		});
		expect(makeCheckout().describe()).toEqual({
			name: "checkout",
			kind: "pipe",
			path: "",
			mode: "async",
			children: [
				step("user"),
				{
					name: "(profile+orders)",
					kind: "parallel",
					path: "(profile+orders)",
					mode: "async",
					children: [
						nested("profile", "profile", "enrich", [
							step("raw", "profile/raw"),
							step("profile", "profile/profile"),
						]),
						step("orders"),
					],
					policy: { concurrency: 2 },
				},
				{
					name: "review",
					kind: "when",
					path: "review",
					mode: "async",
					children: [step("review")],
				},
				{
					name: "payment",
					kind: "strategy",
					path: "payment",
					mode: "async",
					children: [
						step("pix", "payment:pix"),
						{
							name: "card",
							kind: "step",
							path: "payment:card",
							mode: "async",
							children: [
								nested("card", "payment:card", "pay", [
									step("auth", "payment:card/auth"),
									step("capture", "payment:card/capture"),
								]),
							],
							policy: { retry: 3, timeout: 2000 },
						},
					],
					cases: ["pix", "card"],
				},
				step("receipt"),
			],
		});
	});

	test("policy appears only with retry, timeout or concurrency", () => {
		const d = pipe<number>("p")(
			{ a: { run: () => 1, capture: false, snapshot: false } },
			{ b: { run: () => 1, retry: { times: 0 } } },
			{ parallel: { c: () => 1 } },
		).describe();
		expect("policy" in (d.children[0] ?? {})).toBe(false);
		expect(d.children[1]?.policy).toEqual({ retry: 0 });
		expect("policy" in (d.children[2] ?? {})).toBe(false);
	});

	test("cases list every case in declaration order with otherwise last", () => {
		const d = pipe<string>("p")({
			z: {
				otherwise: () => 0,
				strategy: (s) => s.input,
				cases: { b: () => 1, a: () => 2 },
			},
		}).describe();
		expect(d.children[0]?.cases).toEqual(["b", "a", "otherwise"]);
		expect(d.children[0]?.children.map((c) => c.path)).toEqual([
			"z:b",
			"z:a",
			"z:otherwise",
		]);
	});

	test("nested pipe descriptions carry the pipe name; the root does not", () => {
		const d = pipe<number>("outer")({
			a: { pipe: pay, from: () => order },
		}).describe();
		expect("pipe" in d).toBe(false);
		expect(d.children[0]?.pipe).toBe("pay");
		expect(Object.keys(d.children[0] ?? {})).toEqual([
			"name",
			"kind",
			"path",
			"mode",
			"pipe",
			"children",
		]);
	});

	test("describe never calls user functions", () => {
		const boom = () => {
			throw new Error("called");
		};
		const p = pipe<number>("p")(
			{ a: boom },
			{ b: { when: boom, then: boom } },
			{ c: { strategy: boom, cases: { x: boom }, otherwise: boom } },
			{ d: { pipe: pay, from: boom } },
			{
				e: {
					run: boom,
					encode: boom,
					decode: boom,
					retry: { times: 1, delay: boom, when: boom },
				},
			},
		);
		expect(() => p.describe()).not.toThrow();
	});

	test("JSON.stringify of a description is stable and has no undefined keys", () => {
		const d = makeCheckout().describe();
		const json = JSON.stringify(d);
		expect(JSON.stringify(makeCheckout().describe())).toBe(json);
		const walk = (node: object): void => {
			for (const [key, value] of Object.entries(node)) {
				expect(value).not.toBeUndefined();
				if (key === "children")
					for (const child of value as object[]) walk(child);
			}
		};
		walk(d);
	});
});
