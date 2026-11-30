import { describe, expect, test } from "bun:test";
import type { PipeSpec } from "@esteira/core/spec";
import { toTypeScript } from "./index";

const spec = (stages: unknown[], extra: object = {}): PipeSpec =>
	({ name: "flow", stages, ...extra }) as PipeSpec;

describe("toTypeScript", () => {
	test("a name without an import is a TypeError that says where to give it", () => {
		expect(() => toTypeScript(spec([{ a: { use: "missing" } }]))).toThrow(
			'@esteira/codegen: no import for functions "missing" (give options.imports.functions["missing"])',
		);
	});

	test("an opaque node has no code", () => {
		const opaque = { opaque: "step", path: "a", reason: "function" };
		expect(() => toTypeScript(spec([{ a: opaque }]))).toThrow(
			/has no code \(opaque\)/,
		);
	});

	test("imports take free identifiers: a name of a helper or of pipe is renamed", () => {
		const source = toTypeScript(
			spec([
				{ a: { use: "at" } },
				{ b: { use: "pipe" } },
				{ c: { use: "x-y" } },
			]),
			{
				imports: {
					functions: {
						at: { from: "./f" },
						pipe: { from: "./f" },
						"x-y": { from: "./g" },
					},
				},
			},
		);
		expect(source).toContain('import { at as at2, pipe as pipe2 } from "./f";');
		expect(source).toContain('import { "x-y" as xY } from "./g";');
		expect(source).toContain("call(at2, at(s), ctx)");
	});

	test("version, mode, type names and the export name are written", () => {
		const source = toTypeScript(
			spec([{ a: { value: 1 } }], { mode: "sync", version: "2" }),
			{
				exportName: "myFlow",
				typeNames: { entry: "In", output: "Out" },
				imports: { types: { In: { from: "./types" } } },
			},
		);
		expect(source).toContain('import type { In } from "./types";');
		expect(source).toContain(
			'export const myFlow = pipe.sync<In, Out>("flow", { version: "2" })(',
		);
		expect(source).not.toContain("function call");
	});

	test("a template keeps __proto__ an own key and $literal values as they are", () => {
		const source = toTypeScript(
			spec([
				{
					a: {
						value: JSON.parse(
							'{ "__proto__": "$input", "note": { "$literal": "$x" } }',
						),
					},
				},
			]),
		);
		expect(source).toContain('["__proto__"]: at(s, "input")');
		expect(source).toContain('note: "$x"');
	});

	test("the same spec gives the same source", () => {
		const options = { imports: { functions: { f: { from: "./f" } } } };
		const flow = spec([{ a: { use: "f", from: "$input.id" } }]);
		expect(toTypeScript(flow, options)).toBe(toTypeScript(flow, options));
	});
});
