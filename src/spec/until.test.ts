/** retry.until in JSON specs: validation, run and toJSON. */
import { describe, expect, test } from "bun:test";
import { fromJSON } from "../compose";
import { EsteiraError } from "../domain/errors";
import type { PipeSpec, Registry } from "../types";
import { specSchema } from "./schema";
import { validateSpec } from "./validate";

let calls = 0;
const registry: Registry = {
	functions: {
		status: () => {
			calls++;
			return { done: calls >= 3, n: calls };
		},
	},
};

const spec = {
	name: "poll",
	stages: [
		{
			status: {
				use: "status",
				retry: { times: 5, until: "$output.done" },
			},
		},
	],
} as const satisfies PipeSpec;

describe("retry.until in a spec", () => {
	test("polls until the path is truthy", async () => {
		calls = 0;
		expect(await fromJSON(spec, registry).run(undefined)).toEqual({
			done: true,
			n: 3,
		});
	});

	test("takes an expression over $output", async () => {
		calls = 0;
		const p = fromJSON(
			{
				name: "poll",
				stages: [
					{
						status: {
							use: "status",
							retry: { times: 1, until: { gte: ["$output.n", 10] } },
						},
					},
				],
			},
			registry,
		);
		const error: unknown = await p.run(undefined).catch((e) => e);
		expect(error).toBeInstanceOf(EsteiraError);
		expect((error as EsteiraError).code).toBe("unmet");
	});

	test("toJSON writes it back", () => {
		expect(fromJSON(spec, registry).toJSON()).toEqual({
			format: "esteira-spec/1",
			...spec,
			mode: "async",
		} as never);
	});

	test("validateSpec allows only $output and checks the expression", () => {
		const bad = {
			name: "poll",
			stages: [
				{ before: { use: "status" } },
				{
					status: {
						use: "status",
						retry: { times: 1, until: { and: ["$before.done", { nope: 1 }] } },
					},
				},
			],
		};
		const issues = validateSpec(bad, registry).map((i) => [i.code, i.pointer]);
		expect(issues).toContainEqual([
			"unknown_path",
			"/stages/1/status/retry/until/and/0",
		]);
		expect(issues.some(([code]) => code === "invalid_expr")).toBe(true);
		expect(validateSpec(spec, registry)).toEqual([]);
	});

	test("validateSpec refuses an until on the retry of a map", () => {
		const issues = validateSpec(
			{
				name: "m",
				stages: [
					{
						all: {
							map: "$input",
							run: { use: "status" },
							retry: { times: 1, until: "$output" },
						},
					},
				],
			},
			registry,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_policy", "/stages/0/all/retry/until"],
		]);
	});

	test("the schema accepts until", () => {
		const retry = (
			specSchema as { $defs: Record<string, { properties: object }> }
		).$defs.retry;
		expect(Object.keys(retry?.properties ?? {})).toContain("until");
	});

	test("an until written as a function in TypeScript stays opaque", async () => {
		const { pipe } = await import("../compose");
		const one = () => 1;
		const p = pipe<number>("ts")({
			a: { run: one, retry: { times: 1, until: (n: number) => n > 0 } },
		});
		expect(p.toJSON({ registry: { functions: { one } } }).stages[0]).toEqual({
			a: { opaque: "step", path: "a", reason: "retry.until" },
		});
	});
});
