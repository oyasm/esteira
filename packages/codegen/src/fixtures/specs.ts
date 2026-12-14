/**
 * The example specs of the equivalence test, besides the golden ones: those of the @esteira/core/spec tests (wait,
 * undo, expressions), one with every policy key, and one of 27 stages that toTypeScript chains with .pipe(...).
 * Layer: packages (codegen), test fixture.
 */
import type { PipeSpec } from "@esteira/core/spec";

/** wait.test.ts: a wait with data, validate and deadline. */
export const approvals: PipeSpec = {
	name: "approvals-json",
	mode: "async",
	stages: [
		{
			approval: {
				wait: {
					data: { order: "$input.id", note: { $literal: "$raw" } },
					validate: "decision",
					deadline: 3600000,
				},
			},
		},
		{ out: { value: { id: "$input.id", approved: "$approval" } } },
	],
};

/** wait.test.ts: a sync map whose item is an inline pipe with a wait, then an empty wait. */
export const fan: PipeSpec = {
	name: "fan",
	mode: "sync",
	stages: [
		{
			lines: {
				map: "$input",
				run: {
					pipe: {
						name: "line",
						stages: [
							{ price: { use: "price" } },
							{ ok: { wait: { data: "$input.sku" } } },
						],
					},
				},
			},
		},
		{ plain: { wait: {} } },
	],
};

/** undo.test.ts: undo on use, pipe, value, when and the run of a map; the last step fails. */
export const booking: PipeSpec = {
	name: "booking",
	mode: "async",
	stages: [
		{
			seat: { use: "reserve", from: "$input.list.0", undo: { use: "release" } },
		},
		{ card: { pipe: "payment", undo: { use: "refund" } } },
		{ note: { value: "held", undo: { use: "release" } } },
		{
			extra: {
				when: "$input",
				run: { use: "charge", undo: { use: "refund" } },
			},
		},
		{
			items: {
				map: "$input.list",
				run: { use: "double", from: "$input", undo: { use: "undouble" } },
			},
		},
		{ ship: { use: "ship" } },
	],
};

const when = (expr: unknown) => ({ when: expr, run: { value: true } });

/** expr.test.ts and more: every operator of an expression, in when, strategy and map. */
export const expressions = {
	name: "expressions",
	mode: "sync",
	stages: [
		{
			a: {
				value: {
					vip: "$input.vip",
					total: "$input.total",
					method: "$input.method",
					tags: ["x", "y"],
				},
			},
		},
		{ e1: when({ and: [{ gt: ["$a.total", 100] }, "$a.vip"] }) },
		{
			e2: when({
				or: [{ lt: ["$a.total", "100"] }, { lt: ["$a.method", "pix"] }],
			}),
		},
		{
			e3: when({
				and: [
					{ eq: ["$a.tags", { $literal: ["x", "y"] }] },
					{ ne: ["$a.method", "pix"] },
				],
			}),
		},
		{
			e4: when({
				and: [
					{ in: ["$a.method", { $literal: ["pix", "card"] }] },
					{ in: ["vip", "$a"] },
				],
			}),
		},
		{
			e5: when({
				and: [{ exists: "$a.total" }, { not: { exists: "$a.nope.deep" } }],
			}),
		},
		{
			e6: when({
				and: [
					{ gte: ["$a.total", { $literal: 150 }] },
					{ lte: ["$a.method", "pix"] },
				],
			}),
		},
		{ e7: when({ eq: ["$input", { $literal: { vip: true } }] }) },
		{
			e8: when({
				eq: [
					{ coalesce: ["$a.nope", "$a.method", { $literal: "none" }] },
					"pix",
				],
			}),
		},
		{
			e9: when({ or: [{ coalesce: [] }, { coalesce: ["$a.nope", "$a.vip"] }] }),
		},
		{
			computed: {
				value: {
					label: { $expr: { coalesce: ["$input.label", "$a.method"] } },
					current: { $expr: { eq: ["$input.makeCurrent", true] } },
					list: ["$a.vip", { $expr: { coalesce: ["$input.nope", 0] } }],
					top: { $expr: "$input.method" },
				},
			},
		},
		{
			fallback: {
				strategy: { coalesce: ["$input.override", "$a.method"] },
				cases: { pix: { use: "f" }, card: { use: "g" } },
				otherwise: { value: "none" },
			},
		},
		{
			pick: {
				strategy: { $literal: "k" },
				cases: { k: { use: "f" }, other: { use: "g" } },
			},
		},
		{
			by: {
				strategy: "$a.method",
				cases: { pix: { use: "g" } },
				otherwise: { value: "none" },
			},
		},
		{
			big: {
				map: { $literal: [1, 2] },
				run: { value: { n: "$input", vip: "$parent.a.vip" } },
			},
		},
		{
			out: {
				value: {
					e: ["$e1", "$e2", "$e3", "$e4", "$e5", "$e6", "$e7", "$e8", "$e9"],
					pick: "$pick",
					fallback: "$fallback",
					computed: "$computed",
					by: "$by",
					big: "$big",
				},
			},
		},
	],
} as PipeSpec;

/** Sleeps: for ms, and until a time read from the state; both woken by the signal of the case. */
export const sleeps: PipeSpec = {
	name: "sleeps",
	mode: "async",
	stages: [
		{ rest: { sleep: { for: 100 } } },
		{ due: { sleep: { until: "$input.at" } } },
		{ out: { value: { rest: "$rest", due: "$due" } } },
	],
};

/** Standard Schemas: the root input and output, and a wait validated by a schema. */
export const schemas: PipeSpec = {
	name: "schemas",
	mode: "async",
	input: "positive",
	output: "positive",
	stages: [
		{ twice: { use: "double", from: "$input" } },
		{ more: { wait: { validate: "positive" } } },
		{ sum: { value: { twice: "$twice", more: "$more" } } },
	],
};

/** Every policy key: retry with a condition and an until, timeout with settle, codec, capture, snapshot, undo, settle (on a node, a when, a map, a group). */
export const policies: PipeSpec = {
	name: "policies",
	mode: "async",
	stages: [
		{
			tried: {
				use: "flaky",
				from: "$input.n",
				retry: { times: 2, delay: 5, when: "always" },
				timeout: { ms: 1000, settle: true },
			},
		},
		{
			coded: { use: "double", from: "$tried", codec: "stamp", capture: false },
		},
		{ quiet: { value: "$coded", snapshot: false, undo: { use: "release" } } },
		{
			go: {
				when: "$input.go",
				run: { use: "double", from: 1 },
				retry: { times: 1, until: { gte: ["$output", 2] } },
			},
		},
		{ shipped: { use: "ship", settle: true } },
		{ maybe: { when: "$input.go", run: { use: "ship" }, settle: true } },
		{
			each: {
				map: "$input.list",
				run: { use: "double", from: "$input" },
				concurrency: 2,
				settle: true,
				retry: { times: 1 },
			},
		},
		{
			parallel: { ok: { use: "double", from: 2 }, bad: { use: "ship" } },
			settle: true,
		},
		{
			out: {
				value: {
					tried: "$tried",
					coded: "$coded",
					go: "$go",
					each: "$each",
					ok: "$ok",
					bad: "$bad.ok",
				},
			},
		},
	],
};

const filler = (name: string, index: number) => ({
	[name]: { value: { prev: "$first", index } },
});

/** 27 stages: three links of a chain; paths of every kind cross the links, and a wait suspends in the third. */
export const long: PipeSpec = {
	name: "long",
	mode: "async",
	stages: [
		{ first: { use: "double", from: "$input.n" } },
		{ ks: { use: "keys" } },
		...Array.from({ length: 9 }, (_, i) => filler(`v${i + 3}`, i + 3)),
		{ ks2: { use: "keys" } },
		{ tenant: { value: "$parent.tenant" } },
		{ items: { map: "$input.list", run: { use: "keys", from: "$parent" } } },
		{
			firsts: {
				map: "$input.list",
				run: { value: ["$input", "$parent.first", "$parent.ks2.0"] },
			},
		},
		{
			parallel: {
				x: { use: "double", from: "$first" },
				y: { value: "$input.n" },
			},
		},
		{
			inl: {
				pipe: {
					name: "inner",
					stages: [{ a: { use: "double", from: "$input" } }],
				},
				from: "$x",
			},
		},
		{ cond: { when: { gt: ["$x", 5] }, run: { value: "$v4.index" } } },
		{
			pick: {
				strategy: "$input.kind",
				cases: { a: { value: 1 } },
				otherwise: { value: 2 },
			},
		},
		{ held: { use: "reserve", from: "$first", undo: { use: "release" } } },
		...Array.from({ length: 3 }, (_, i) => filler(`w${i}`, i)),
		{ ask: { wait: { data: { first: "$first", tenant: "$parent.tenant" } } } },
		{ boom: { when: "$input.fail", run: { use: "ship" } } },
		{ ks3: { use: "keys" } },
		{
			out: {
				value: {
					first: "$first",
					ks: "$ks",
					ks2: "$ks2",
					ks3: "$ks3",
					tenant: "$tenant",
					items: "$items",
					firsts: "$firsts",
					x: "$x",
					y: "$y",
					inl: "$inl",
					cond: "$cond",
					pick: "$pick",
					ask: "$ask",
				},
			},
		},
	],
};

/** A parallel group with needs: test reads build, deploy reads build (a dependency of test) and test. */
export const graph: PipeSpec = {
	name: "graph",
	mode: "async",
	stages: [
		{ first: { use: "double", from: "$input.n" } },
		{
			parallel: {
				build: { use: "double", from: "$first" },
				lint: { value: "$first" },
				test: { use: "double", from: "$build" },
				deploy: {
					value: { built: "$build", tested: "$test", first: "$first" },
				},
			},
			needs: { test: ["build"], deploy: ["test", "lint"] },
			concurrency: 2,
		},
		{ out: { value: { build: "$build", test: "$test", deploy: "$deploy" } } },
	],
};

/** The same group with settle: a failing build skips test and deploy, which read it as an outcome. */
export const graphSettled: PipeSpec = {
	name: "graphSettled",
	mode: "async",
	stages: [
		{
			parallel: {
				build: { when: "$input.fail", run: { use: "ship" } },
				lint: { value: 1 },
				test: { value: "$build" },
				deploy: { value: ["$build", "$test", "$lint"] },
			},
			needs: { test: ["build"], deploy: ["test", "lint"] },
			settle: true,
		},
		{ out: { value: { test: "$test", deploy: "$deploy", lint: "$lint" } } },
	],
};
