/**
 * Builds the policy of a spec node (retry, timeout, capture, codec, snapshot, undo) as a declaration node
 * takes it, with the registered functions resolved by name and tagged so toJSON writes them back.
 * Layer: spec
 */

import type { Expr } from "../domain/expr";
import type { Registry, SpecPath } from "../types";
import { functionOf, lookup } from "./build-lookup";
import { compileSource } from "./paths";
import { NO_CTX, tagged } from "./tags";
import { POLICY } from "./validate-shared";

type Spec = Record<string, unknown>;
type RetrySpec = {
	times: number;
	delay?: number;
	when?: string;
	until?: SpecPath | Expr;
};
type UndoSpec = { use: string };

/** The policy keys present on a spec node, as written. */
export function policyKeys(s: Spec): Spec {
	const policy: Spec = {};
	for (const key of POLICY) if (Object.hasOwn(s, key)) policy[key] = s[key];
	return policy;
}

/** The policy keys of a spec node, as a declaration node takes them (retry, codec and undo resolved). */
export function policyOf(registry: Registry, s: Spec): Spec {
	const policy: Spec = {};
	if (s.retry) policy.retry = retryOf(registry, s.retry as RetrySpec);
	if (s.timeout !== undefined) policy.timeout = s.timeout;
	if (s.capture === false) policy.capture = false;
	if (typeof s.codec === "string")
		Object.assign(policy, codecOf(registry, s.codec));
	if (s.snapshot === false) policy.snapshot = false;
	if (s.undo !== undefined) policy.undo = undoOf(registry, s.undo as UndoSpec);
	if (s.settle === true) policy.settle = true;
	return policy;
}

/** Wraps target in { run, ...policy } when the spec node has policy keys. */
export function withPolicy(
	registry: Registry,
	target: unknown,
	s: Spec,
): unknown {
	const policy = policyOf(registry, s);
	return Object.keys(policy).length > 0 ? { run: target, ...policy } : target;
}

/**
 * The undo of a node: { use } names a registered function, called with the output of the node and the ctx
 * (the state is not passed: a registered function takes (value, ctx)).
 */
function undoOf(registry: Registry, spec: UndoSpec): unknown {
	const name = spec.use;
	const fn = functionOf(registry, name);
	return tagged(
		(output: unknown, _state: unknown, ctx = NO_CTX) => fn(output, ctx),
		{ kind: "undo", name },
	);
}

function retryOf(registry: Registry, retry: RetrySpec): Spec {
	const name = retry.when;
	const when =
		name === undefined
			? undefined
			: tagged(
					(error: unknown) =>
						// A name removed from the registry after the build retries nothing.
						registry.retryWhen?.[name]?.(error) === true,
					{ kind: "retryWhen", name },
				);
	const source = retry.until;
	let until: ((output: unknown) => boolean) | undefined;
	if (source !== undefined) {
		const resolve = compileSource(source);
		until = tagged((output: unknown) => Boolean(resolve({ output }, NO_CTX)), {
			kind: "until",
			source,
		});
	}
	return {
		times: retry.times,
		...(retry.delay !== undefined ? { delay: retry.delay } : {}),
		...(when ? { when } : {}),
		...(until ? { until } : {}),
	};
}

function codecOf(registry: Registry, name: string): Spec {
	const codec = lookup(registry.codecs, name, "codec");
	return {
		encode: tagged((value: unknown) => codec.encode(value), {
			kind: "codec",
			name,
		}),
		decode: tagged((data: unknown) => codec.decode(data), {
			kind: "codec",
			name,
		}),
	};
}
