/** { "sleep": { "for" } | { "until" } } in a JSON spec: validation, run and toJSON. */
import { describe, expect, test } from "bun:test";
import { fromJSON } from "../compose";
import type { EsteiraError } from "../domain/errors";
import { manualClock } from "../testing";
import type { PipeSpec } from "../types";
import { specSchema } from "./schema";
import { validateSpec } from "./validate";

const spec = {
	name: "cooldown",
	mode: "async",
	stages: [
		{ rest: { sleep: { for: 100 } } },
		{ due: { sleep: { until: "$input.dueAt" } } },
		{ out: { value: { rest: "$rest", due: "$due" } } },
	],
} as const satisfies PipeSpec;

describe("sleep in a spec", () => {
	test("sleeps for ms, then until a time read from the state", async () => {
		const clock = manualClock(0);
		const p = fromJSON(spec, {});
		const first = await p.start({ dueAt: 500 }, { clock });
		if (first.status !== "suspended") throw new Error("expected a suspension");
		expect(first.waits[0]?.until).toBe(100);
		await clock.advance(100);
		const second = (await p
			.resume(first.snapshot, { clock })
			.catch((e: unknown) => e)) as EsteiraError<"suspended">;
		const waits = second.details.waits;
		expect(waits.map((w) => [w.path, w.until])).toEqual([["due", 500]]);
		await clock.advance(400);
		expect(await p.resume(second.details.snapshot as never, { clock })).toEqual(
			{
				rest: 100,
				due: 500,
			},
		);
	});

	test("toJSON writes it back", () => {
		expect(fromJSON(spec, {}).toJSON()).toEqual({
			format: "esteira-spec/1",
			...spec,
		});
	});

	test("validateSpec checks its body", () => {
		const issues = validateSpec(
			{
				name: "bad",
				stages: [
					{ a: { sleep: { for: -1 } } },
					{ b: { sleep: { until: "$nope" } } },
					{ c: { sleep: { for: 1, until: "$input" } } },
				],
			},
			{},
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["invalid_shape", "/stages/0/a/sleep/for"],
			["unknown_path", "/stages/1/b/sleep/until"],
			["invalid_shape", "/stages/2/c/sleep"],
		]);
	});

	test("the schema has sleep", () => {
		expect(JSON.stringify(specSchema)).toContain('"sleep"');
	});
});
