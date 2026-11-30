import { describe, expect, test } from "bun:test";
import { specSchema } from "./schema";

type Json = unknown;
type Schema = { readonly [keyword: string]: unknown };

const isObject = (value: Json): value is Record<string, Json> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function typeOk(type: Json, value: Json): boolean {
	if (type === "integer") return Number.isInteger(value);
	if (type === "array") return Array.isArray(value);
	if (type === "object") return isObject(value);
	return typeof value === type;
}

function resolve(schema: Schema): Schema {
	const target = schema.$ref;
	if (typeof target !== "string") return schema;
	const name = target.replace("#/$defs/", "");
	return (specSchema.$defs as Record<string, Schema>)[name] as Schema;
}

/** The subset of draft 2020-12 that specSchema uses. */
function valid(raw: Schema, value: Json): boolean {
	const schema = resolve(raw);
	// biome-ignore lint/suspicious/noExplicitAny: a tiny validator over untyped schema keywords
	const rules: [string, (rule: any) => boolean][] = [
		["type", (r) => typeOk(r, value)],
		["const", (r) => Object.is(r, value)],
		["enum", (r) => r.includes(value)],
		["minimum", (r) => typeof value !== "number" || value >= r],
		["minLength", (r) => typeof value !== "string" || value.length >= r],
		["pattern", (r) => typeof value !== "string" || new RegExp(r).test(value)],
		["minItems", (r) => !Array.isArray(value) || value.length >= r],
		["items", (r) => !Array.isArray(value) || value.every((v) => valid(r, v))],
		["required", (r) => !isObject(value) || r.every((k: string) => k in value)],
		[
			"minProperties",
			(r) => !isObject(value) || Object.keys(value).length >= r,
		],
		[
			"maxProperties",
			(r) => !isObject(value) || Object.keys(value).length <= r,
		],
		["not", (r) => !valid(r, value)],
		["anyOf", (r) => r.some((s: Schema) => valid(s, value))],
		["oneOf", (r) => r.filter((s: Schema) => valid(s, value)).length === 1],
		[
			"properties",
			(r) =>
				!isObject(value) ||
				Object.entries(value).every(([k, v]) => !(k in r) || valid(r[k], v)),
		],
		[
			"additionalProperties",
			(r) =>
				!isObject(value) ||
				Object.entries(value).every(([k, v]) => {
					if (k in ((schema.properties as object) ?? {})) return true;
					return r !== false && (r === true || valid(r, v));
				}),
		],
	];
	return rules.every(
		([keyword, check]) => !(keyword in schema) || check(schema[keyword]),
	);
}

const ok = (spec: Json) => valid(specSchema, spec);

const SHAPES: Record<string, Json> = {
	use: {
		name: "p",
		stages: [
			{
				a: {
					use: "f",
					from: "$input.x",
					retry: { times: 2, delay: 5, when: "w" },
					timeout: { ms: 5, settle: true },
					capture: false,
					undo: { use: "u" },
				},
			},
		],
	},
	value: {
		name: "p",
		mode: "sync",
		version: "v1",
		stages: [{ a: { value: { x: "$input" }, codec: "c", snapshot: false } }],
	},
	parallel: {
		name: "p",
		stages: [
			{
				parallel: { a: { use: "f" }, b: { use: "g" } },
				concurrency: 2,
				settle: true,
			},
		],
	},
	strategy: {
		name: "p",
		stages: [
			{
				s: {
					strategy: { eq: ["$input", 1] },
					cases: { x: { use: "f" } },
					otherwise: { use: "g" },
				},
			},
		],
	},
	when: {
		name: "p",
		stages: [
			{ w: { when: "$input.ok", run: { use: "f" }, timeout: 10 } },
			{ x: { when: "$w", then: { use: "g" } } },
		],
	},
	map: {
		name: "p",
		stages: [
			{
				m: {
					map: "$input.list",
					run: { use: "f" },
					concurrency: 3,
					settle: true,
				},
			},
		],
	},
	wait: {
		name: "p",
		stages: [{ w: { wait: { data: { a: 1 }, validate: "v", deadline: 100 } } }],
	},
	inline: {
		name: "p",
		stages: [
			{
				i: {
					pipe: { name: "inner", mode: "async", stages: [{ a: { use: "f" } }] },
					from: "$input",
				},
			},
		],
	},
	named: { name: "p", stages: [{ i: { pipe: "other" } }] },
};

describe("specSchema", () => {
	test("is a draft 2020-12 schema", () => {
		expect(specSchema.$schema).toBe(
			"https://json-schema.org/draft/2020-12/schema",
		);
	});

	for (const [name, spec] of Object.entries(SHAPES))
		test(`accepts a ${name} spec`, () => {
			expect(ok(spec)).toBe(true);
		});

	test("accepts every golden spec", async () => {
		const dir = new URL("../../tests/golden/specs/", import.meta.url).pathname;
		const files = [...new Bun.Glob("*.json").scanSync(dir)];
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			const spec = await Bun.file(dir + file).json();
			expect({ file, ok: ok(spec) }).toEqual({ file, ok: true });
		}
	});

	const BAD: [string, Json][] = [
		["no stages", { name: "p" }],
		["empty stages", { name: "p", stages: [] }],
		["no name", { stages: [{ a: { use: "f" } }] }],
		[
			"unknown key on the pipe",
			{ name: "p", stages: [{ a: { use: "f" } }], extra: 1 },
		],
		["bad mode", { name: "p", mode: "fast", stages: [{ a: { use: "f" } }] }],
		[
			"a stage with two keys",
			{ name: "p", stages: [{ a: { use: "f" }, b: { use: "g" } }] },
		],
		["an empty parallel", { name: "p", stages: [{ parallel: {} }] }],
		[
			"a node with no shape",
			{ name: "p", stages: [{ a: { from: "$input" } }] },
		],
		[
			"a node of two shapes",
			{ name: "p", stages: [{ a: { use: "f", value: 1 } }] },
		],
		[
			"an opaque node",
			{
				name: "p",
				stages: [{ a: { opaque: "step", path: "a", reason: "function" } }],
			},
		],
		["a when without run", { name: "p", stages: [{ a: { when: "$input" } }] }],
		[
			"retry without times",
			{ name: "p", stages: [{ a: { use: "f", retry: {} } }] },
		],
		[
			"a policy the shape lacks",
			{ name: "p", stages: [{ a: { wait: {}, retry: { times: 1 } } }] },
		],
		[
			"capture true",
			{ name: "p", stages: [{ a: { use: "f", capture: true } }] },
		],
		[
			"a strategy without cases",
			{ name: "p", stages: [{ a: { strategy: "$input" } }] },
		],
		["a map without run", { name: "p", stages: [{ a: { map: "$input" } }] }],
		[
			"a path that is not one",
			{ name: "p", stages: [{ a: { when: "input", run: { use: "f" } } }] },
		],
	];
	for (const [name, spec] of BAD)
		test(`rejects ${name}`, () => {
			expect(ok(spec)).toBe(false);
		});
});
