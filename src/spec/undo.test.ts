import { describe, expect, test } from "bun:test";
import { fromJSON, pipe } from "../compose";
import { EsteiraError } from "../domain/errors";
import type { PipeSpec, Registry } from "../types";
import { validateSpec } from "./validate";

class Boom extends Error {
	override name = "Boom";
}

function registry(calls: string[]): Registry {
	return {
		functions: {
			reserve: (input: number) => `seat-${input}`,
			charge: () => ({ id: "c1" }),
			release: (seat: unknown, ctx) => {
				calls.push(`release:${String(seat)}:${ctx.path}`);
			},
			refund: (charge: { id: string }) => {
				calls.push(`refund:${charge.id}`);
			},
			double: (n: number) => n * 2,
			undouble: (n: unknown) => {
				calls.push(`undouble:${String(n)}`);
			},
			ship: () => {
				throw new Boom("no truck");
			},
		},
		pipes: {
			payment: pipe<unknown, { id: string }>("payment")({
				c: () => ({ id: "p1" }),
			}),
		},
	};
}

const spec: PipeSpec = {
	name: "booking",
	mode: "async",
	stages: [
		{
			seat: { use: "reserve", from: "$input.list.0", undo: { use: "release" } },
		},
		{ card: { pipe: "payment", undo: { use: "refund" } } },
		{ note: { value: "held", undo: { use: "release" } } },
		{
			extra: {
				when: "$input",
				run: { use: "charge", undo: { use: "refund" } },
			},
		},
		{
			items: {
				map: "$input.list",
				run: { use: "double", from: "$input", undo: { use: "undouble" } },
			},
		},
		{ ship: { use: "ship" } },
	],
};

describe("undo with a policy on the when", () => {
	test("a run with its own undo accepts retry on the when, like the TypeScript literal", () => {
		const spec = (extra: object): PipeSpec =>
			({
				name: "p",
				stages: [
					{
						a: {
							when: "$input.x",
							run: { use: "reserve", undo: { use: "release" } },
							...extra,
						},
					},
				],
			}) as PipeSpec;
		const reg = registry([]);
		expect(validateSpec(spec({ retry: { times: 2 } }), reg)).toEqual([]);
		expect(
			validateSpec(spec({ undo: { use: "release" } }), reg).map((i) => i.code),
		).toEqual(["invalid_policy"]);
	});
});

describe("undo in JSON", () => {
	test("undo is { use }: the registered function gets the output and the ctx; toJSON writes it back", async () => {
		const calls: string[] = [];
		const flow = fromJSON(spec, registry(calls));
		expect(flow.toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
		const error = await Promise.resolve(flow.run({ list: [1, 2] })).catch(
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toEqual([
			"undouble:4",
			"undouble:2",
			"refund:c1",
			"release:held:note",
			"refund:p1",
			"release:seat-1:seat",
		]);
	});

	test("an undo on the when goes on its run, as the rest of its policy", () => {
		const calls: string[] = [];
		const flow = fromJSON(
			{
				name: "w",
				stages: [
					{
						x: {
							when: "$input",
							run: { use: "charge" },
							undo: { use: "refund" },
						},
					},
				],
			},
			registry(calls),
		);
		expect(flow.toJSON().stages).toEqual([
			{
				x: { when: "$input", run: { use: "charge", undo: { use: "refund" } } },
			},
		]);
	});

	test("an undo given as a TypeScript function makes the node opaque", () => {
		const flow = pipe<number>("ts")({ a: { run: () => 1, undo: () => 0 } });
		expect(flow.toJSON().stages).toEqual([
			{ a: { opaque: "step", path: "a", reason: "function" } },
		]);
		const named = fromJSON(
			{ name: "n", stages: [{ a: { use: "charge" } }] },
			registry([]),
		);
		const mounted = pipe<number>("m")({
			a: { pipe: named, undo: () => 0 },
		});
		expect(mounted.toJSON().stages).toEqual([
			{ a: { opaque: "pipe", path: "a", reason: "undo" } },
		]);
	});

	test("validation: undo is { use } with a registered function, and only where policy goes", () => {
		const issues = validateSpec(
			{
				name: "bad",
				stages: [
					{ a: { use: "charge", undo: "refund" } },
					{ b: { use: "charge", undo: { use: "missing" } } },
					{ c: { use: "charge", undo: { use: "refund", from: "$input" } } },
					{
						d: {
							map: "$input",
							run: { use: "charge" },
							undo: { use: "refund" },
						},
					},
					{
						e: {
							strategy: "$input",
							cases: { x: { use: "charge" } },
							undo: { use: "refund" },
						},
					},
				],
			},
			registry([]),
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_policy", "/stages/0/a/undo"],
			["unknown_function", "/stages/1/b/undo/use"],
			["invalid_policy", "/stages/2/c/undo/from"],
			["invalid_policy", "/stages/3/d/undo"],
			["invalid_policy", "/stages/4/e/undo"],
		]);
		expect(() =>
			fromJSON(
				{ name: "bad", stages: [{ a: { use: "charge", undo: 1 as never } }] },
				registry([]),
			),
		).toThrow(EsteiraError);
	});
});
