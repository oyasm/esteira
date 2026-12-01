/**
 * What the tests load as a project: a module of pipes (one that waits, one sync), a registry, its manifest
 * and a spec over it. It prints on stdout when imported, as code of a project may do. Layer: mcp (tests)
 */
import { pipe } from "@esteira/core";
import type { PipeSpec, Registry } from "@esteira/core/spec";
import type { RegistryManifest } from "@esteira/ui-model";

console.log("fixtures loaded");

const decision = (raw: unknown): { approved: boolean } => {
	if (typeof raw !== "object" || raw === null || !("approved" in raw))
		throw new TypeError("approved is missing");
	return { approved: raw.approved === true };
};

export const approval = pipe<{ amount: number }, string>("approval")(
	{ order: (s) => ({ amount: s.input.amount }) },
	{
		approval: {
			wait: { data: (s) => ({ amount: s.order.amount }), validate: decision },
		},
	},
	{ result: (s) => (s.approval.approved ? "refunded" : "refused") },
);

export const totals = pipe.sync<number[], number>("totals")(
	{ sum: (s) => s.input.reduce((a, b) => a + b, 0) },
	{ total: (s) => s.sum * 2 },
);

export const registry: Registry = {
	functions: {
		double: (n: number) => n * 2,
		inc: (n: number) => n + 1,
		decision,
	},
	pipes: { totals },
	retryWhen: { transient: () => true },
};

export const manifest: RegistryManifest = {
	functions: {
		double: { title: "Double", description: "Twice a number" },
		inc: {},
		decision: {},
	},
	pipes: { totals: { mode: "sync" } },
	retryWhen: ["transient"],
};

/** Valid over the registry and the manifest: two functions, a retry condition and the registered pipe. */
export const spec: PipeSpec = {
	name: "numbers",
	stages: [
		{
			twice: {
				use: "double",
				from: "$input.n",
				retry: { times: 1, when: "transient" },
			},
		},
		{ next: { use: "inc", from: "$twice" } },
		{ sum: { pipe: "totals", from: ["$twice", "$next"] } },
	],
};
