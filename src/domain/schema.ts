/**
 * Standard Schema (https://standardschema.dev), the interface zod, valibot, arktype and others implement: the
 * types are written here, as the specification asks, so the library keeps no dependency. A schema validates
 * the input and the output of a run (pipe(name, { input, output })) and the payload of a wait
 * ({ wait: { validate: schema } }); what it gives back replaces the value (a schema may transform it), and its
 * issues fail with EsteiraError "invalid-value". The schemas of a pipe are kept next to its compiled tree.
 * Layer: domain.
 */
import { EsteiraError } from "./errors";
import type { CompiledPipe } from "./node";

/** A Standard Schema (v1): what pipe options and a wait take. Input is what it accepts, Output what it gives. */
export interface StandardSchema<Input = unknown, Output = Input> {
	readonly "~standard": {
		readonly version: 1;
		readonly vendor: string;
		readonly validate: (
			value: unknown,
		) => StandardResult<Output> | Promise<StandardResult<Output>>;
		readonly types?:
			| { readonly input: Input; readonly output: Output }
			| undefined;
	};
}

/** What validate gives: the value, or the issues. */
export type StandardResult<Output> =
	| { readonly value: Output; readonly issues?: undefined }
	| { readonly issues: readonly SchemaIssue[] };

/** One problem a schema found. */
export interface SchemaIssue {
	readonly message: string;
	/** Where in the value: keys, or segments { key }. */
	readonly path?:
		| readonly (PropertyKey | { readonly key: PropertyKey })[]
		| undefined;
}

/** Where a schema validates: the input or the output of a run, or the signal of the wait at path. */
export interface SchemaSite {
	readonly at: "input" | "output" | "signal";
	/** The pipe for input and output; the path of the wait for a signal. */
	readonly path: string;
}

export function isStandardSchema(value: unknown): value is StandardSchema {
	if (typeof value !== "object" && typeof value !== "function") return false;
	if (value === null) return false;
	const props = (value as { "~standard"?: unknown })["~standard"];
	return (
		typeof props === "object" &&
		props !== null &&
		(props as { version?: unknown }).version === 1 &&
		typeof (props as { validate?: unknown }).validate === "function"
	);
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
	typeof (value as { then?: unknown } | null)?.then === "function";

function settle(result: StandardResult<unknown>, site: SchemaSite): unknown {
	if (result.issues !== undefined)
		throw new EsteiraError("invalid-value", {
			at: site.at,
			path: site.path,
			issues: result.issues,
		});
	return result.value;
}

/**
 * The value through schema: what it gives back, or EsteiraError "invalid-value" with its issues. A promise
 * when the schema is async (the caller refuses it in a sync pipe).
 */
export function validateValue(
	schema: StandardSchema,
	value: unknown,
	site: SchemaSite,
): unknown {
	const result = schema["~standard"].validate(value);
	return isThenable(result)
		? Promise.resolve(result).then((r) => settle(r, site))
		: settle(result, site);
}

/** The schemas of a pipe, as pipe(name, { input, output }) gave them. */
export interface PipeSchemas {
	readonly input?: StandardSchema;
	readonly output?: StandardSchema;
}

const schemas = new WeakMap<CompiledPipe, PipeSchemas>();

/** @internal Keeps the schemas of a pipe with its compiled tree. */
export function setSchemas(pipe: CompiledPipe, value: PipeSchemas): void {
	if (value.input || value.output) schemas.set(pipe, value);
}

/** @internal The schemas of a compiled pipe, or undefined when it has none. */
export function schemasOf(pipe: CompiledPipe): PipeSchemas | undefined {
	return schemas.get(pipe);
}

/** The schema a wait.validate was made from (see waitValidate), for toJSON. */
const origins = new WeakMap<object, StandardSchema>();

/** The validate of a wait made from a schema: the payload through it, at the path of the wait. */
export function waitValidate(
	schema: StandardSchema,
	path: string,
): (raw: unknown) => unknown {
	const validate = (raw: unknown) =>
		validateValue(schema, raw, { at: "signal", path });
	origins.set(validate, schema);
	return validate;
}

/** The schema a wait.validate came from, when it came from one. */
export function schemaOfValidate(
	validate: unknown,
): StandardSchema | undefined {
	return typeof validate === "function" ? origins.get(validate) : undefined;
}
