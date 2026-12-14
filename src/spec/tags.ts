/**
 * The tags that tie a generated function to the spec it came from, so toJSON can write it back.
 * Layer: spec
 */
import type { Expr } from "../domain/expr";
import type { Context, InlinePipeSpec, SpecPath, Template } from "../types";

/** What a function generated from a spec stands for (for toJSON). */
export type Tag =
	| { kind: "use"; name: string; from?: Template }
	| { kind: "value"; value: Template }
	| { kind: "select"; pipe: string | InlinePipeSpec; from?: Template }
	| { kind: "selector"; source: SpecPath | Expr }
	| { kind: "predicate"; source: SpecPath | Expr }
	| { kind: "items"; source: SpecPath | Expr }
	| { kind: "codec"; name: string }
	| { kind: "retryWhen"; name: string }
	| { kind: "until"; source: SpecPath | Expr }
	| { kind: "wake"; source: SpecPath | Expr }
	| { kind: "undo"; name: string };

// biome-ignore lint/complexity/noBannedTypes: tags are keyed by function identity
export const tags = new WeakMap<Function, Tag>();

export function tagged<F extends (...args: never[]) => unknown>(
	fn: F,
	tag: Tag,
): F {
	tags.set(fn, tag);
	return fn;
}

/**
 * The registry name a Standard Schema was built from (root input and output, wait validate), for toJSON: a
 * schema has no function to tag. The last name a build gave it wins; toJSON({ registry }) looks there first.
 */
export const schemaNames = new WeakMap<object, string>();

export function namedSchema<T extends object>(schema: T, name: string): T {
	schemaNames.set(schema, name);
	return schema;
}

/**
 * The ctx of generated functions is optional (a default value), so their length is 1 and they do not make
 * the executor record a trail; the executor passes a ctx anyway, which $parent reads.
 */
export const NO_CTX: Context<unknown> | undefined = undefined;
