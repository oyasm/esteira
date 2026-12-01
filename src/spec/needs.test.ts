import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { versionOf } from "../domain/version";
import type { PipeSpec, Registry } from "../types";
import { validateSpec } from "./index";
import { toJSON } from "./serialize";

const registry = (): Registry => ({
	functions: {
		build: () => "artifact",
		lint: () => "clean",
		test: (v: unknown) => `tested:${String(v)}`,
	},
});

const spec = (needs: unknown, test: unknown = { use: "test" }) => ({
	name: "ci",
	stages: [
		{
			parallel: { build: { use: "build" }, lint: { use: "lint" }, test },
			needs,
		},
	],
});

const issues = (s: unknown) =>
	validateSpec(s, registry()).map((i) => [i.code, i.pointer]);

describe("needs in a parallel stage of a spec", () => {
	test("toJSON then fromJSON keeps describe() and version", () => {
		const first = pipe.fromJSON(
			spec({ test: ["build"] }) as unknown as PipeSpec,
			registry(),
		);
		const json = toJSON(compiledOf(first), registry());
		expect(json.stages[0]).toMatchObject({ needs: { test: ["build"] } });
		const second = pipe.fromJSON(json as unknown as PipeSpec, registry());
		expect(second.describe()).toEqual(first.describe());
		expect(versionOf(compiledOf(second))).toBe(versionOf(compiledOf(first)));
		expect(first.describe().children[0]?.policy?.needs).toEqual({
			test: ["build"],
		});
	});

	test("a group without needs writes none", () => {
		const built = pipe.fromJSON(
			spec(undefined) as unknown as PipeSpec,
			registry(),
		);
		expect(JSON.stringify(toJSON(compiledOf(built), registry()))).not.toContain(
			"needs",
		);
	});

	test("every invalid needs has its pointer", () => {
		expect(issues(spec({ test: ["build"] }))).toEqual([]);
		expect(issues(spec("build"))).toEqual([
			["invalid_needs", "/stages/0/needs"],
		]);
		expect(issues(spec({ test: "build" }))).toEqual([
			["invalid_needs", "/stages/0/needs/test"],
		]);
		expect(issues(spec({ test: ["build", 3] }))).toEqual([
			["invalid_needs", "/stages/0/needs/test/1"],
		]);
		expect(issues(spec({ ghost: ["build"] }))).toEqual([
			["invalid_needs", "/stages/0/needs/ghost"],
		]);
		expect(issues(spec({ test: ["ghost"] }))).toEqual([
			["invalid_needs", "/stages/0/needs/test/0"],
		]);
		expect(issues(spec({ test: ["test"] }))).toEqual([
			["invalid_needs", "/stages/0/needs/test/0"],
		]);
		expect(issues(spec({ test: ["build", "build"] }))).toEqual([
			["invalid_needs", "/stages/0/needs/test/1"],
		]);
		expect(issues(spec({ build: ["test"], test: ["build"] }))).toEqual([
			["invalid_needs", "/stages/0/needs/test/0"],
		]);
	});

	test("paths of the ancestors are in scope, others are not", () => {
		const read = { use: "test", from: "$build" };
		expect(issues(spec({ test: ["build"] }, read))).toEqual([]);
		expect(issues(spec({ test: ["lint"] }, read))).toEqual([
			["unknown_path", "/stages/0/parallel/test/from"],
		]);
		expect(issues(spec(undefined, read))).toEqual([
			["unknown_path", "/stages/0/parallel/test/from"],
		]);
	});

	test("the scope is transitive", () => {
		const s = {
			name: "ci",
			stages: [
				{
					parallel: {
						a: { use: "build" },
						b: { use: "lint" },
						c: { use: "test", from: "$a" },
					},
					needs: { b: ["a"], c: ["b"] },
				},
			],
		};
		expect(issues(s)).toEqual([]);
	});

	test("fromJSON runs a graph where test reads $build", async () => {
		const built = pipe.fromJSON(
			spec(
				{ test: ["build"] },
				{ use: "test", from: "$build" },
			) as unknown as PipeSpec,
			registry(),
		);
		const out = (await built.run(undefined)) as Record<string, unknown>;
		expect(out.test).toBe("tested:artifact");
	});
});
