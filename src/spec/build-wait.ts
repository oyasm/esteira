/**
 * Builds the declaration node of a wait spec: data resolved like a value, validate the registered function
 * (both tagged, so toJSON writes them back) or else the registered schema, deadline as it is.
 * Layer: spec.
 */
import type { Expr } from "../domain/expr";
import type { Registry, SpecPath, Template } from "../types";
import { functionOf } from "./build-lookup";
import { compileSource, compileTemplate, type State } from "./paths";
import { NO_CTX, namedSchema, tagged } from "./tags";

/** { sleep: { for } | { until } } from a validated spec node; until reads the state, tagged for toJSON. */
export function sleepOf(s: Record<string, unknown>): unknown {
	const body = s.sleep as { for?: number; until?: SpecPath | Expr };
	if (body.until === undefined) return { sleep: { for: body.for } };
	const resolve = compileSource(body.until);
	return {
		sleep: {
			until: tagged((state: State, ctx = NO_CTX) => resolve(state, ctx), {
				kind: "wake",
				source: body.until,
			}),
		},
	};
}

/** { wait: { data?, validate?, deadline? } } from a validated spec node. */
export function waitOf(
	registry: Registry,
	s: Record<string, unknown>,
): unknown {
	const body = s.wait as {
		data?: Template;
		validate?: string;
		deadline?: number;
	};
	const wait: Record<string, unknown> = {};
	if (Object.hasOwn(body, "data")) {
		const resolve = compileTemplate(body.data as Template);
		wait.data = tagged((state: State, ctx = NO_CTX) => resolve(state, ctx), {
			kind: "value",
			value: body.data as Template,
		});
	}
	const name = body.validate;
	if (name !== undefined && !Object.hasOwn(registry.functions ?? {}, name)) {
		const schema = registry.schemas?.[name];
		if (schema) wait.validate = namedSchema(schema, name);
	} else if (name !== undefined) {
		const fn = functionOf(registry, name);
		wait.validate = tagged((raw: unknown) => fn(raw, NO_CTX), {
			kind: "use",
			name,
		});
	}
	if (body.deadline !== undefined) wait.deadline = body.deadline;
	return { wait };
}
