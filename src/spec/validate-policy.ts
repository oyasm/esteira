import { isPlainObject } from "../declare/nodes";
import type { Mode } from "../types";
import { at, hasOwnKey, isCount, own, type Sink } from "./validate-shared";

/** The policy keys of a node (retry, timeout, capture, codec, snapshot) against the registry and the mode. */
export function checkPolicy(
	c: Sink,
	node: Record<string, unknown>,
	pointer: string,
	path: string,
	mode: Mode,
): void {
	const bad = (key: string, message: string) =>
		c.issue("invalid_policy", at(pointer, key), message, path);
	const registry = c.registry;
	if (node.retry !== undefined) {
		const retry = node.retry;
		if (!isPlainObject(retry))
			bad("retry", "retry must be { times, delay?, when? }");
		else {
			const rp = at(pointer, "retry");
			for (const key of Object.keys(retry)) {
				if (key !== "times" && key !== "delay" && key !== "when")
					c.issue(
						"invalid_policy",
						at(rp, key),
						`unknown retry key "${key}"`,
						path,
					);
			}
			if (!isCount(retry.times, 0))
				c.issue(
					"invalid_policy",
					at(rp, "times"),
					"retry.times must be an integer >= 0",
					path,
				);
			if (retry.delay !== undefined) {
				if (mode === "sync")
					c.issue(
						"invalid_policy",
						at(rp, "delay"),
						"a sync pipe retries at once: retry.delay is not accepted",
						path,
					);
				else if (!isCount(retry.delay, 1))
					c.issue(
						"invalid_policy",
						at(rp, "delay"),
						"retry.delay must be an integer > 0",
						path,
					);
			}
			if (retry.when !== undefined) {
				const name = retry.when;
				if (typeof name !== "string")
					c.issue(
						"invalid_policy",
						at(rp, "when"),
						"retry.when must be the name of a function in registry.retryWhen",
						path,
					);
				else if (!hasOwnKey(registry.retryWhen, name))
					c.issue(
						"unknown_retry_when",
						at(rp, "when"),
						`no function "${name}" in registry.retryWhen`,
						path,
					);
				else if (typeof own(registry.retryWhen, name) !== "function")
					c.issue(
						"invalid_registry",
						at("/registry/retryWhen", name),
						`registry.retryWhen["${name}"] is not a function`,
						path,
					);
			}
		}
	}
	if (node.timeout !== undefined) {
		if (mode === "sync") bad("timeout", "a sync pipe has no timeout");
		else if (!isCount(node.timeout, 1))
			bad("timeout", "timeout must be an integer > 0");
	}
	if (node.capture !== undefined && node.capture !== false)
		bad("capture", "capture accepts only false");
	if (node.snapshot !== undefined && node.snapshot !== false)
		bad("snapshot", "snapshot accepts only false");
	if (node.codec !== undefined) {
		const name = node.codec;
		const found = own(registry.codecs, name as string) as
			| { encode?: unknown; decode?: unknown }
			| undefined;
		if (typeof name !== "string")
			bad("codec", "codec must be the name of a codec in registry.codecs");
		else if (!hasOwnKey(registry.codecs, name))
			c.issue(
				"unknown_codec",
				at(pointer, "codec"),
				`no codec "${name}" in registry.codecs`,
				path,
			);
		else if (
			typeof found !== "object" ||
			found === null ||
			typeof found.encode !== "function" ||
			typeof found.decode !== "function"
		)
			c.issue(
				"invalid_registry",
				at("/registry/codecs", name),
				`registry.codecs["${name}"] needs encode and decode functions`,
				path,
			);
	}
}
