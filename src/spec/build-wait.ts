/**
 * Builds the declaration node of a wait spec: data resolved like a value, validate the registered function
 * (both tagged, so toJSON writes them back), deadline as it is.
 * Layer: spec.
 */
import type { Registry, Template } from "../types";
import { compileTemplate, type State } from "./paths";
import { NO_CTX, tagged } from "./tags";

type Fn = (value: unknown, ctx: unknown) => unknown;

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
	if (name !== undefined) {
		const fn = (registry.functions as Record<string, Fn>)[name] as Fn;
		wait.validate = tagged((raw: unknown) => fn(raw, NO_CTX), {
			kind: "use",
			name,
		});
	}
	if (body.deadline !== undefined) wait.deadline = body.deadline;
	return { wait };
}
