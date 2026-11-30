/**
 * Typed lookups of the names a spec holds in the registry. Validation has already checked every name, so a
 * miss here is a bug of the caller (a registry changed between validate and build), reported as such.
 * Layer: spec
 */
import type { Registry } from "../types";

/** What a registered function is called with by a generated step: the value and an optional ctx. */
export type Fn = (value: unknown, ctx: unknown) => unknown;

/** The entry of a table by name, own keys only; throws when the table has none. */
export function lookup<T>(
	table: { readonly [name: string]: T } | undefined,
	name: string,
	kind: string,
): T {
	const found =
		table !== undefined && Object.hasOwn(table, name) ? table[name] : undefined;
	if (found === undefined)
		throw new TypeError(
			`esteira: no ${kind} "${name}" in the registry (validate the spec before building it)`,
		);
	return found;
}

/**
 * A registered function as the build calls it. The ctx a generated step passes may be undefined (its
 * default), which the declared (value, ctx: Context) signature does not admit; this is the one widening.
 */
export function functionOf(registry: Registry, name: string): Fn {
	return lookup(registry.functions, name, "function") as Fn;
}
