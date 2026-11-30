/**
 * Validation of the policy keys of a node (retry, timeout, capture, codec, snapshot) against the registry and the mode.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import type { Mode } from "../types";
import { at, hasOwnKey, isCount, own, type Sink } from "./validate-shared";

function checkRetryWhen(c: Sink, name: unknown, pointer: string, path: string) {
	const where = at(pointer, "when");
	if (typeof name !== "string")
		c.issue(
			"invalid_policy",
			where,
			"retry.when must be the name of a function in registry.retryWhen",
			path,
		);
	else if (!hasOwnKey(c.registry.retryWhen, name))
		c.issue(
			"unknown_retry_when",
			where,
			`no function "${name}" in registry.retryWhen`,
			path,
		);
	else if (typeof own(c.registry.retryWhen, name) !== "function")
		c.issue(
			"invalid_registry",
			at("/registry/retryWhen", name),
			`registry.retryWhen["${name}"] is not a function`,
			path,
		);
}

function checkRetryDelay(
	c: Sink,
	delay: unknown,
	pointer: string,
	path: string,
	mode: Mode,
): void {
	const where = at(pointer, "delay");
	if (mode === "sync")
		c.issue(
			"invalid_policy",
			where,
			"a sync pipe retries at once: retry.delay is not accepted",
			path,
		);
	else if (!isCount(delay, 1))
		c.issue(
			"invalid_policy",
			where,
			"retry.delay must be an integer > 0",
			path,
		);
}

function checkRetry(
	c: Sink,
	retry: unknown,
	pointer: string,
	path: string,
	mode: Mode,
): void {
	const rp = at(pointer, "retry");
	if (!isPlainObject(retry)) {
		c.issue(
			"invalid_policy",
			rp,
			"retry must be { times, delay?, when? }",
			path,
		);
		return;
	}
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
	if (retry.delay !== undefined)
		checkRetryDelay(c, retry.delay, rp, path, mode);
	if (retry.when !== undefined) checkRetryWhen(c, retry.when, rp, path);
}

function isCodec(found: unknown): boolean {
	return (
		isPlainObject(found) &&
		typeof found.encode === "function" &&
		typeof found.decode === "function"
	);
}

function checkCodec(c: Sink, name: unknown, pointer: string, path: string) {
	if (typeof name !== "string")
		c.issue(
			"invalid_policy",
			at(pointer, "codec"),
			"codec must be the name of a codec in registry.codecs",
			path,
		);
	else if (!hasOwnKey(c.registry.codecs, name))
		c.issue(
			"unknown_codec",
			at(pointer, "codec"),
			`no codec "${name}" in registry.codecs`,
			path,
		);
	else if (!isCodec(own(c.registry.codecs, name)))
		c.issue(
			"invalid_registry",
			at("/registry/codecs", name),
			`registry.codecs["${name}"] needs encode and decode functions`,
			path,
		);
}

/** timeout: an integer ms > 0, or { ms, settle?: true }. */
function checkTimeout(
	c: Sink,
	timeout: unknown,
	pointer: string,
	path: string,
) {
	const tp = at(pointer, "timeout");
	const bad = (where: string, message: string) =>
		c.issue("invalid_policy", where, message, path);
	if (isCount(timeout, 1)) return;
	if (!isPlainObject(timeout)) {
		bad(tp, "timeout must be an integer > 0 or { ms, settle? }");
		return;
	}
	for (const key of Object.keys(timeout))
		if (key !== "ms" && key !== "settle")
			bad(at(tp, key), `unknown timeout key "${key}"`);
	if (!isCount(timeout.ms, 1))
		bad(at(tp, "ms"), "timeout.ms must be an integer > 0");
	if (timeout.settle !== undefined && timeout.settle !== true)
		bad(at(tp, "settle"), "timeout.settle accepts only true");
}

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
	if (node.retry !== undefined) checkRetry(c, node.retry, pointer, path, mode);
	if (node.timeout !== undefined) {
		if (mode === "sync") bad("timeout", "a sync pipe has no timeout");
		else checkTimeout(c, node.timeout, pointer, path);
	}
	if (node.capture !== undefined && node.capture !== false)
		bad("capture", "capture accepts only false");
	if (node.snapshot !== undefined && node.snapshot !== false)
		bad("snapshot", "snapshot accepts only false");
	if (node.codec !== undefined) checkCodec(c, node.codec, pointer, path);
}
