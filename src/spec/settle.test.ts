/** "settle": true on a node of a JSON spec: validation, run and toJSON. */
import { describe, expect, test } from "bun:test";
import { fromJSON } from "../compose";
import type { PipeSpec, Registry } from "../types";
import { specSchema } from "./schema";
import { validateSpec } from "./validate";

const registry: Registry = {
	functions: {
		boom: () => {
			throw new Error("boom");
		},
		release: () => undefined,
	},
};

const spec = {
	name: "collect",
	mode: "async",
	stages: [
		{ a: { use: "boom", settle: true } },
		{ b: { when: "$input", run: { use: "boom" }, settle: true } },
		{ out: { value: { a: "$a.ok", b: "$b" } } },
	],
} as const satisfies PipeSpec;

describe("settle in a spec", () => {
	test("the outcome enters the state and the run goes on", async () => {
		expect(await fromJSON(spec, registry).run(false)).toEqual({
			a: false,
			b: { ok: true },
		});
	});

	test("toJSON writes it back (on a when, with the policy of its run)", () => {
		const json = fromJSON(spec, registry).toJSON();
		expect(json.stages[0]).toEqual({ a: { use: "boom", settle: true } });
		expect(json.stages[1]).toEqual({
			b: { when: "$input", run: { use: "boom", settle: true } },
		});
		expect(fromJSON(json, registry).toJSON()).toEqual(json);
	});

	test("validateSpec refuses a settle that is not true, and settle with undo", () => {
		const issues = validateSpec(
			{
				name: "bad",
				stages: [
					{ a: { use: "boom", settle: false } },
					{ b: { use: "boom", settle: true, undo: { use: "release" } } },
				],
			},
			registry,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_policy", "/stages/0/a/settle"],
			["invalid_policy", "/stages/1/b/settle"],
		]);
	});

	test("the schema accepts settle on a use", () => {
		expect(JSON.stringify(specSchema)).toContain('"settle":{"const":true}');
	});
});
