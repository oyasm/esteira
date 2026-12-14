/**
 * The cases of the equivalence test: each spec with the fixture its registry is in, the runs (input, parent,
 * signal) both pipes get, and the options toTypeScript is given.
 * Layer: packages (codegen), test fixture.
 */
import type { PipeSpec, Registry } from "@esteira/core/spec";
import { toTypeScript } from "../index";
import type { CodegenImports, CodegenOptions } from "../options";
import * as examples from "./examples";
import * as golden from "./golden";
import {
	approvals,
	booking,
	expressions,
	fan,
	graph,
	graphSettled,
	long,
	policies,
	schemas,
	sleeps,
} from "./specs";

export interface Run {
	readonly input: unknown;
	/** RunOptions.parent. */
	readonly parent?: unknown;
	/** The payload resumed into every wait of a suspension. */
	readonly signal?: unknown;
}

export interface Case {
	readonly name: string;
	readonly spec: PipeSpec;
	readonly fixture: "golden" | "examples";
	readonly runs: readonly Run[];
	readonly options?: CodegenOptions;
}

const goldenSpec = (name: string): Promise<PipeSpec> =>
	Bun.file(
		new URL(`../../../../tests/golden/specs/${name}.json`, import.meta.url),
	).json();

export const CASES: readonly Case[] = [
	{
		name: "checkout",
		spec: await goldenSpec("checkout"),
		fixture: "golden",
		runs: [{ input: { userId: "card" } }, { input: { userId: "pix" } }],
	},
	{
		name: "syncDoubler",
		spec: await goldenSpec("sync-doubler"),
		fixture: "golden",
		runs: [{ input: { n: 4, big: true } }, { input: { n: 1, big: false } }],
		options: {
			typeNames: { entry: "DoublerIn", output: "DoublerOut" },
			imports: {
				types: {
					DoublerIn: { from: "../../src/fixtures/golden" },
					DoublerOut: { from: "../../src/fixtures/golden" },
				},
			},
		},
	},
	{
		name: "saga",
		spec: await goldenSpec("saga"),
		fixture: "golden",
		runs: [{ input: { n: 2, id: "abc", list: [1, 2] } }],
	},
	{
		name: "fanout",
		spec: await goldenSpec("fanout"),
		fixture: "golden",
		runs: [{ input: { list: [1, 2, 3], n: 5 } }],
	},
	{
		name: "approvals",
		spec: approvals,
		fixture: "examples",
		runs: [
			{ input: { id: "o1" }, signal: { approved: true } },
			{ input: { id: "o2" }, signal: {} },
		],
	},
	{
		name: "fan",
		spec: fan,
		fixture: "examples",
		runs: [{ input: [{ sku: "a", qty: 1 }], signal: true }, { input: [] }],
	},
	{
		name: "booking",
		spec: booking,
		fixture: "examples",
		runs: [{ input: { list: [1, 2] } }],
	},
	{
		name: "expressions",
		spec: expressions,
		fixture: "examples",
		runs: [
			{ input: { vip: true, total: 150, method: "pix" } },
			{ input: { vip: false, total: "150", method: "card" } },
			{ input: { vip: true, total: 100, method: "pix" } },
			{ input: { vip: true, total: 99, method: "a" } },
			{ input: { vip: true } },
			{ input: {} },
			{ input: { vip: null, method: "pix", override: "card" } },
			{ input: { vip: 0, method: "card", override: null } },
			{ input: { label: "given", makeCurrent: true, method: "pix" } },
		],
	},
	{
		name: "policies",
		spec: policies,
		fixture: "examples",
		runs: [
			{ input: { n: 1, go: true, list: [1, 2] } },
			{ input: { n: 2, go: false, list: [] } },
		],
	},
	{
		name: "sleeps",
		spec: sleeps,
		fixture: "examples",
		runs: [{ input: { at: 5_000 }, signal: null }],
	},
	{
		name: "schemas",
		spec: schemas,
		fixture: "examples",
		runs: [{ input: 2, signal: 3 }, { input: -1 }, { input: 1, signal: 0 }],
	},
	{
		name: "graph",
		spec: graph,
		fixture: "examples",
		runs: [{ input: { n: 2 } }],
	},
	{
		name: "graphSettled",
		spec: graphSettled,
		fixture: "examples",
		runs: [{ input: { fail: false } }, { input: { fail: true } }],
	},
	{
		name: "long",
		spec: long,
		fixture: "examples",
		runs: [
			{
				input: { n: 3, list: [1, 2], kind: "a" },
				parent: { tenant: "t1" },
				signal: "yes",
			},
			{ input: { n: 1, list: [], kind: "b", fail: true }, signal: 1 },
		],
	},
];

const KINDS = ["functions", "pipes", "codecs", "retryWhen", "schemas"] as const;

function importsOf(registry: Registry, from: string): CodegenImports {
	return Object.fromEntries(
		KINDS.map((kind) => [
			kind,
			Object.fromEntries(
				Object.keys(registry[kind] ?? {}).map((name) => [name, { from }]),
			),
		]),
	);
}

export const registryOf = (c: Case): Registry =>
	c.fixture === "golden" ? golden.registry : examples.registry;

/** The generated module of a case, importing the registry of its fixture from .tmp/equivalence. */
export function sourceOf(c: Case): string {
	const imports = importsOf(registryOf(c), `../../src/fixtures/${c.fixture}`);
	return toTypeScript(c.spec, {
		...c.options,
		imports: { ...imports, ...c.options?.imports },
		exportName: "generated",
	});
}
