/**
 * The registry of the example specs (the specs of the @esteira/core/spec tests, and the ones written for codegen),
 * one export per name, for the modules generated in the equivalence test to import. Calls are recorded in
 * calls, which reset() empties before each run.
 * Layer: packages (codegen), test fixture.
 */

import type { Context } from "@esteira/core";
import { codec, pipe } from "@esteira/core";
import type { Registry } from "@esteira/core/spec";

export const calls: string[] = [];
let attempts = 0;

/** Empties calls and the attempts of flaky, so two runs see the same sequence. */
export function reset(): void {
	calls.length = 0;
	attempts = 0;
}

class Boom extends Error {
	override name = "Boom";
}

export const decision = (raw: { approved?: unknown }) => {
	if (typeof raw?.approved !== "boolean") throw new Error("bad decision");
	return raw.approved;
};
export const price = (line: { qty: number }) => line.qty * 10;
export const reserve = (input: number) => `seat-${input}`;
export const charge = () => ({ id: "c1" });
export const release = (seat: unknown, ctx: Context<unknown>) => {
	calls.push(`release:${String(seat)}:${ctx.path}`);
};
export const refund = (paid: { id: string }) => {
	calls.push(`refund:${paid.id}`);
};
export const double = (n: number) => n * 2;
export const undouble = (n: unknown) => {
	calls.push(`undouble:${String(n)}`);
};
export const ship = () => {
	throw new Boom("no truck");
};
export const f = () => 1;
export const g = () => 2;
/** The keys of what it gets: the whole state when the node has no from. */
export const keys = (value: object) => Object.keys(value);
/** Fails every odd attempt. */
export const flaky = (n: number) => {
	attempts++;
	if (attempts % 2 === 1) throw new Error(`flaky ${attempts}`);
	return n + attempts;
};
export const always = (_error: unknown) => true;
export const payment = pipe<unknown, { id: string }>("payment")({
	c: () => ({ id: "p1" }),
});
export const stamp = codec(
	(value: number) => ({ n: value }),
	(data: { n: number }) => data.n,
);

/** A Standard Schema written by hand: a positive number, else an issue. */
export const positive: NonNullable<Registry["schemas"]>[string] = {
	"~standard": {
		version: 1,
		vendor: "fixture",
		validate: (value) =>
			typeof value === "number" && value > 0
				? { value }
				: { issues: [{ message: "must be a positive number" }] },
	},
};

export const registry: Registry = {
	functions: {
		decision,
		price,
		reserve,
		charge,
		release,
		refund,
		double,
		undouble,
		ship,
		f,
		g,
		keys,
		flaky,
	},
	pipes: { payment },
	codecs: { stamp },
	retryWhen: { always },
	schemas: { positive },
};
