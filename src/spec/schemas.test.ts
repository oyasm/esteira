/** Standard Schemas in JSON specs: registry.schemas, "input"/"output" at the root and wait "validate". */
import { describe, expect, test } from "bun:test";
import { fromJSON } from "../compose";
import type { EsteiraError } from "../domain/errors";
import type { PipeSpec, Registry, StandardSchema } from "../types";
import { specSchema } from "./schema";
import { validateSpec } from "./validate";

const positive: StandardSchema<unknown, number> = {
	"~standard": {
		version: 1,
		vendor: "test",
		validate: (value) =>
			typeof value === "number" && value > 0
				? { value }
				: { issues: [{ message: "must be a positive number" }] },
	},
};

const registry: Registry = {
	functions: { double: (s: { input: number }) => s.input * 2 },
	schemas: { positive },
};

const spec = {
	name: "double",
	input: "positive",
	output: "positive",
	stages: [{ twice: { use: "double" } }],
} as const satisfies PipeSpec;

describe("schemas in a spec", () => {
	test("input and output go through the registered schemas", async () => {
		const p = fromJSON(spec, registry);
		expect(await p.run(2)).toBe(4);
		const error = await p.run(-1).catch((e: unknown) => e);
		expect((error as EsteiraError).code).toBe("invalid-value");
		expect((error as EsteiraError<"invalid-value">).details.at).toBe("input");
	});

	test("toJSON writes the names back", () => {
		expect(fromJSON(spec, registry).toJSON()).toEqual({
			format: "esteira-spec/1",
			...spec,
			mode: "async",
		});
	});

	test("toJSON({ registry }) names a schema given in TypeScript", async () => {
		const { pipe } = await import("../compose");
		const fresh = { "~standard": { ...positive["~standard"] } };
		const p = pipe("p", { input: fresh })({ a: (s) => s.input });
		expect(p.toJSON({ registry: { schemas: { fresh } } }).input).toBe("fresh");
		expect(p.toJSON().input).toBeUndefined();
	});

	test("wait validate names a schema when no function has the name", async () => {
		const p = fromJSON(
			{
				name: "approve",
				stages: [{ amount: { wait: { validate: "positive" } } }],
			},
			registry,
		);
		const started = await p.start(undefined);
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		const refused = await p
			.resume(started.snapshot, { signals: { amount: 0 } })
			.catch((e: unknown) => e);
		expect((refused as EsteiraError).code).toBe("invalid-value");
		expect(await p.resume(started.snapshot, { signals: { amount: 3 } })).toBe(
			3,
		);
		expect(p.toJSON().stages).toEqual([
			{ amount: { wait: { validate: "positive" } } },
		]);
	});

	test("validateSpec reports unknown schemas, bad entries and nested input", () => {
		const issues = validateSpec(
			{
				name: "bad",
				input: "missing",
				output: 3,
				stages: [
					{ a: { use: "double" } },
					{
						b: {
							pipe: {
								name: "inner",
								input: "positive",
								stages: [{ c: { use: "double" } }],
							},
						},
					},
				],
			},
			{ ...registry, schemas: { ...registry.schemas, broken: {} as never } },
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["unknown_schema", "/input"],
			["invalid_shape", "/output"],
			["invalid_shape", "/stages/1/b/pipe/input"],
		]);
		expect(
			validateSpec(
				{ name: "b", input: "broken", stages: [{ a: { use: "double" } }] },
				{ ...registry, schemas: { broken: {} as never } },
			).map((i) => [i.code, i.pointer]),
		).toEqual([["invalid_registry", "/registry/schemas/broken"]]);
	});

	test("the schema accepts input, output and a wait validate", () => {
		const props = (specSchema as { properties: Record<string, unknown> })
			.properties;
		expect(props.input).toBeDefined();
		expect(props.output).toBeDefined();
	});
});
