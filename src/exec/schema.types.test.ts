/** Types of pipe(name, { input, output }) and of wait.validate as a schema: checked by `bun check`. */
import { expect, test } from "bun:test";
import { pipe } from "../index";
import type { StandardSchema } from "../types";

declare const order: StandardSchema<unknown, { id: string }>;
declare const total: StandardSchema<unknown, number>;

test("schema types", () => {
	expect(() => {
		// The input schema types the entry when the pipe has no type arguments.
		const p = pipe("order", { input: order })({
			load: (s) => s.input.id.toUpperCase(),
		});
		void p;
		// A schema whose output is not the entry is refused.
		// @ts-expect-error the schema gives { id: string }, the entry is a number
		pipe<number>("bad", { input: order });
		// The payload of a wait is the output of its schema.
		pipe("approve")(
			{ amount: { wait: { validate: total } } },
			{ next: (s) => s.amount.toFixed(2) },
		);
	}).toBeDefined();
});
