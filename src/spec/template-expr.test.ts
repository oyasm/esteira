import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError } from "../domain/errors";
import type { PipeSpec, Registry } from "../types";
import { validateSpec } from "./validate";

const registry: Registry = {
	functions: { echo: (value: unknown) => value },
};

const spec = (stages: unknown[], mode: "async" | "sync" = "async"): PipeSpec =>
	({ name: "templates", mode, stages }) as PipeSpec;

const next = { next: { value: { label: "from next", n: 0 } } };

describe("{ $expr } in templates", () => {
	test("at the top of a from, inside an object and inside an array", async () => {
		const flow = pipe.fromJSON(
			spec([
				next,
				{
					top: {
						use: "echo",
						from: { $expr: { coalesce: ["$input.label", "$next.label"] } },
					},
				},
				{
					nested: {
						use: "echo",
						from: {
							label: { $expr: { coalesce: ["$input.label", "$next.label"] } },
							current: { $expr: { eq: ["$input.makeCurrent", true] } },
							list: ["$next.n", { $expr: { gt: ["$next.n", -1] } }, "plain"],
						},
					},
				},
				{ out: { value: { top: "$top", nested: "$nested" } } },
			]),
			registry,
		);
		expect(await flow.run({ makeCurrent: true })).toEqual({
			top: "from next",
			nested: {
				label: "from next",
				current: true,
				list: [0, true, "plain"],
			},
		});
		expect(await flow.run({ label: "given" })).toEqual({
			top: "given",
			nested: { label: "given", current: false, list: [0, true, "plain"] },
		});
	});

	test("is evaluated against the state at the node, $parent included, in a sync pipe too", () => {
		const flow = pipe.fromJSON(
			spec(
				[
					next,
					{
						items: {
							map: { $literal: [1, 2] },
							run: {
								value: {
									$expr: { coalesce: ["$parent.input.override", "$input"] },
								},
							},
						},
					},
				],
				"sync",
			),
			registry,
		);
		expect(flow.run({})).toEqual([1, 2]);
		expect(flow.run({ override: "x" })).toEqual(["x", "x"]);
	});

	test("an expression with no defined value passes undefined, and never throws", async () => {
		const flow = pipe.fromJSON(
			spec([
				{
					out: {
						value: {
							a: { $expr: { coalesce: ["$input.nope.deeper"] } },
							b: { $expr: { coalesce: [] } },
						},
					},
				},
			]),
			registry,
		);
		const out = (await flow.run({})) as Record<string, unknown>;
		expect(out).toEqual({ a: undefined, b: undefined });
		expect(Object.hasOwn(out, "a")).toBe(true);
	});

	test("works in the data of a wait", async () => {
		const flow = pipe.fromJSON(
			spec([
				{
					approval: {
						wait: {
							data: {
								who: { $expr: { coalesce: ["$input.owner", "nobody"] } },
							},
						},
					},
				},
			]),
			registry,
		);
		try {
			await flow.run({});
		} catch (error) {
			const e = error as EsteiraError;
			expect(e.code).toBe("suspended");
			if (e.code === "suspended")
				expect(e.details.waits[0]?.data).toEqual({ who: "nobody" });
			return;
		}
		throw new Error("did not suspend");
	});

	test("toJSON writes it back as it was read", () => {
		const stages: unknown[] = [
			next,
			{
				a: {
					use: "echo",
					from: {
						label: { $expr: { coalesce: ["$input.label", "$next.label"] } },
						raw: { $literal: { $expr: "kept" } },
					},
				},
			},
			{ b: { value: { $expr: { not: "$a.label" } } } },
		];
		const flow = pipe.fromJSON(spec(stages), registry);
		expect(flow.toJSON().stages as unknown).toEqual(stages);
		expect(validateSpec(flow.toJSON(), registry)).toEqual([]);
	});

	test("an unknown path, a bad expression and extra keys are issues at load", () => {
		const issues = validateSpec(
			spec([
				next,
				{
					a: {
						use: "echo",
						from: {
							early: { $expr: { coalesce: ["$later.x", "$next.label"] } },
							bad: { $expr: { xor: [1, 2] } },
							mixed: { $expr: "$next.label", other: 1 },
							path: { $expr: "$nope" },
						},
					},
				},
				{ later: { value: 1 } },
			]),
			registry,
		);
		expect(issues.map((issue) => [issue.code, issue.pointer])).toEqual([
			["unknown_path", "/stages/1/a/from/early/$expr/coalesce/0"],
			["invalid_expr", "/stages/1/a/from/bad/$expr/xor"],
			["invalid_shape", "/stages/1/a/from/mixed"],
			["unknown_path", "/stages/1/a/from/path/$expr"],
		]);
		expect(() =>
			pipe.fromJSON(
				spec([{ a: { value: { $expr: { coalesce: ["$nope"] } } } }]),
				registry,
			),
		).toThrow(EsteiraError);
	});
});
