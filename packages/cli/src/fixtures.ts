/**
 * Pipes the CLI tests load as a user module: a checkout that can fail at the card, an approval that waits
 * and a sync pipe, plus a registry for a JSON spec. Layer: cli (tests)
 */
import { pipe } from "@esteira/core";
import type { Registry } from "@esteira/core/spec";

export class CardDeclined extends Error {
	override name = "CardDeclined";
}

type Order = {
	id: string;
	amount: number;
	method: "pix" | "card";
	declined?: boolean;
};

export const checkout = pipe<Order, { receipt: string }>("checkout")(
	{ validate: (s) => s.input },
	{
		payment: {
			strategy: (s) => s.validate.method,
			cases: {
				pix: (s) => `pix-${s.validate.id}`,
				card: {
					run: (s) => {
						if (s.validate.declined)
							throw new CardDeclined("insufficient funds");
						return `card-${s.validate.id}`;
					},
					retry: { times: 1 },
				},
			},
		},
	},
	{ receipt: (s) => ({ receipt: s.payment }) },
);

export const approval = pipe<{ amount: number }, string>("approval")(
	{ order: (s) => ({ amount: s.input.amount }) },
	{
		approval: {
			wait: {
				data: (s) => ({ amount: s.order.amount }),
				validate: (raw: unknown) => {
					if (typeof (raw as { approved?: unknown })?.approved !== "boolean")
						throw new TypeError("approved must be a boolean");
					return raw as { approved: boolean };
				},
			},
		},
	},
	{ result: (s) => (s.approval.approved ? "refunded" : "refused") },
);

export const totals = pipe.sync<number[], number>("totals")(
	{ sum: (s) => s.input.reduce((a, b) => a + b, 0) },
	{ total: (s) => s.sum * 2 },
);

const twice = (s: { input: number }) => s.input * 2;
const plusOne = (s: { twice: number }) => s.twice + 1;

/** Declared in TypeScript with functions the registry holds: esteira json writes it as a full spec. */
export const registered = pipe<number, number>("registered")(
	{ twice },
	{ plusOne: { run: plusOne, retry: { times: 1 } } },
);

/** A map over a list: each item waits its value in ms (the live screen shows its progress bar). */
export const batch = pipe<number[], number[]>("batch")({
	items: {
		map: (s) => s.input,
		run: async (s: { input: number }) => {
			await new Promise((done) => setTimeout(done, s.input));
			return s.input * 2;
		},
		concurrency: 2,
	},
});

export const registry: Registry = {
	functions: {
		double: (n: number) => n * 2,
		inc: (n: number) => n + 1,
		twice,
		plusOne,
	},
};
