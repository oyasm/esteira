/**
 * specSchema: the JSON Schema (draft 2020-12) of a PipeSpec, kept by hand next to the validator. It describes
 * the shape of a spec (keys, kinds of node, policies); what depends on a registry or on the state (names,
 * paths, expressions) stays with validateSpec. See the README, "API" (@esteira/core/spec). Layer: spec
 */

type Schema = { readonly [keyword: string]: unknown };

const PATH: Schema = { type: "string", pattern: "^\\$" };
const COUNT: Schema = { type: "integer", minimum: 1 };
const ref = (name: string): Schema => ({ $ref: `#/$defs/${name}` });
const only = (properties: Schema, required: string[]): Schema => ({
	type: "object",
	properties,
	required,
	additionalProperties: false,
});

const policy: Schema = {
	retry: ref("retry"),
	timeout: ref("timeout"),
	capture: { const: false },
	codec: { type: "string" },
	snapshot: { const: false },
	undo: only({ use: { type: "string" } }, ["use"]),
	settle: { const: true },
};
const pick = (...keys: string[]): Schema =>
	Object.fromEntries(keys.map((key) => [key, policy[key]]));

/** A path into the state or an expression object. */
const condition: Schema = { anyOf: [PATH, { type: "object" }] };

const nodes: Schema[] = [
	only({ use: { type: "string" }, from: {}, ...policy }, ["use"]),
	only(
		{ pipe: { anyOf: [{ type: "string" }, ref("pipe")] }, from: {}, ...policy },
		["pipe"],
	),
	only(
		{
			strategy: condition,
			cases: { type: "object", additionalProperties: ref("node") },
			otherwise: ref("node"),
		},
		["strategy", "cases"],
	),
	only({ when: condition, run: ref("node"), ...policy }, ["when", "run"]),
	only({ value: {}, ...pick("capture", "codec", "snapshot", "undo") }, [
		"value",
	]),
	only(
		{
			map: condition,
			run: ref("node"),
			concurrency: COUNT,
			settle: { const: true },
			...pick("retry", "timeout", "capture"),
		},
		["map", "run"],
	),
	only(
		{
			wait: only(
				{
					data: {},
					validate: { type: "string" },
					deadline: { type: "number", minimum: 0 },
				},
				[],
			),
		},
		["wait"],
	),
	only(
		{
			sleep: {
				oneOf: [
					only({ for: { type: "number", minimum: 0 } }, ["for"]),
					only({ until: condition }, ["until"]),
				],
			},
		},
		["sleep"],
	),
];

const pipeProperties: Schema = {
	name: { type: "string", minLength: 1 },
	mode: { enum: ["async", "sync"] },
	stages: ref("stages"),
};

const defs: Schema = {
	node: { oneOf: nodes },
	retry: only(
		{
			times: COUNT,
			delay: { type: "number", minimum: 0 },
			when: { type: "string" },
			until: condition,
		},
		["times"],
	),
	timeout: {
		oneOf: [COUNT, only({ ms: COUNT, settle: { const: true } }, ["ms"])],
	},
	stages: {
		type: "array",
		minItems: 1,
		items: { oneOf: [ref("parallelStage"), ref("singleStage")] },
	},
	parallelStage: only(
		{
			parallel: {
				type: "object",
				minProperties: 1,
				additionalProperties: ref("node"),
			},
			concurrency: COUNT,
			settle: { const: true },
			needs: {
				type: "object",
				additionalProperties: {
					type: "array",
					items: { type: "string" },
					uniqueItems: true,
				},
			},
		},
		["parallel"],
	),
	singleStage: {
		type: "object",
		minProperties: 1,
		maxProperties: 1,
		not: { required: ["parallel"] },
		additionalProperties: ref("node"),
	},
	pipe: only(pipeProperties, ["name", "stages"]),
};

/**
 * The JSON Schema (draft 2020-12) of a PipeSpec, to check the shape of a spec outside the library (an editor,
 * a CI step) or to generate forms from it. It does not know registries: a name that is not registered, a
 * path to a missing step or a malformed expression pass here and fail in validateSpec.
 * @example
 * specSchema.title; // "esteira pipe spec"
 */
export const specSchema: Schema = {
	$schema: "https://json-schema.org/draft/2020-12/schema",
	$id: "https://esteira.dev/schemas/pipe-spec.json",
	title: "esteira pipe spec",
	type: "object",
	properties: {
		...pipeProperties,
		format: { const: "esteira-spec/1" },
		version: { type: "string", minLength: 1 },
		input: { type: "string", minLength: 1 },
		output: { type: "string", minLength: 1 },
	},
	required: ["name", "stages"],
	additionalProperties: false,
	$defs: defs,
};
