import { describe, expect, test } from "bun:test";
import { fromJSON } from "../compose";
import { validateSpec } from "./validate";

const stages = [{ a: { value: 1 } }];

describe('the spec format, "esteira-spec/1"', () => {
	test("toJSON writes it, and a spec without it still loads", () => {
		const p = fromJSON({ name: "f", stages }, {});
		expect(p.toJSON().format).toBe("esteira-spec/1");
		expect(fromJSON(p.toJSON(), {}).toJSON()).toEqual(p.toJSON());
	});

	test("validateSpec refuses another format, and a format on an inline pipe", () => {
		expect(
			validateSpec({ format: "esteira-spec/2", name: "f", stages }, {}).map(
				(i) => [i.code, i.pointer],
			),
		).toEqual([["invalid_shape", "/format"]]);
		expect(
			validateSpec(
				{
					name: "f",
					stages: [
						{
							b: {
								pipe: { format: "esteira-spec/1", name: "in", stages },
							},
						},
					],
				},
				{},
			).map((i) => i.pointer),
		).toEqual(["/stages/0/b/pipe/format"]);
	});
});
