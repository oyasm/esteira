/**
 * The Standard Schemas of a run: its input before anything runs (not on resume, whose snapshot keeps the
 * validated input), its output after the last stage. What a schema gives back replaces the value; what it
 * refuses is EsteiraError "invalid-value", marked with phase "input" or "output". A sync pipe refuses an async
 * schema with EsteiraError "sync-violation" ("promise"). Layer: exec.
 */
import { EsteiraError, markFailure } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import {
	type StandardSchema,
	schemasOf,
	validateValue,
} from "../domain/schema";
import type { Driver } from "./driver";
import { isThenable, type Maybe } from "./util";

function check(
	d: Driver,
	pipe: CompiledPipe,
	schema: StandardSchema,
	value: unknown,
	at: "input" | "output",
): Maybe<unknown> {
	const mark = (error: unknown) => {
		markFailure(error, { pipe: pipe.name, path: "", attempt: 1, phase: at });
		return error;
	};
	let out: unknown;
	try {
		out = validateValue(schema, value, { at, path: pipe.name });
	} catch (error) {
		throw mark(error);
	}
	if (!isThenable(out)) return out;
	const settled = Promise.resolve(out);
	if (d.mode === "sync") {
		settled.then(undefined, () => undefined); // never awaited: its rejection is not the error
		throw mark(
			new EsteiraError("sync-violation", { path: "", reason: "promise" }),
		);
	}
	return settled.then(undefined, (error: unknown) => {
		throw mark(error);
	});
}

/** The input through the input schema of the pipe, or the input itself when it has none. */
export function checkInput(
	d: Driver,
	pipe: CompiledPipe,
	input: unknown,
): Maybe<unknown> {
	const schema = schemasOf(pipe)?.input;
	return schema ? check(d, pipe, schema, input, "input") : input;
}

/** The output through the output schema of the pipe, or the output itself when it has none. */
export function checkOutput(
	d: Driver,
	pipe: CompiledPipe,
	output: unknown,
): Maybe<unknown> {
	const schema = schemasOf(pipe)?.output;
	return schema ? check(d, pipe, schema, output, "output") : output;
}

/** Whether the pipe has an output schema (the run then checks its output). */
export function hasOutputSchema(pipe: CompiledPipe): boolean {
	return schemasOf(pipe)?.output !== undefined;
}
