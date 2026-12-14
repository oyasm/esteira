/**
 * Compilation of { wait: { data?, validate?, deadline? } }: a leaf node that suspends the run until a signal
 * arrives. data and validate must be functions (not async in a sync pipe), deadline a number of ms >= 0.
 * Layer: declare.
 */

import type { WaitNode } from "../domain/node";
import { isStandardSchema, waitValidate } from "../domain/schema";
import {
	type At,
	declarationError,
	finish,
	needFunction,
	noAsyncInSync,
} from "./compile-options";
import { isPlainObject } from "./nodes";

const WAIT_KEYS: readonly string[] = ["data", "validate", "deadline"];

/** The body of a wait: a plain object with only data, validate and deadline. */
function bodyOf(value: unknown, at: At): Record<string, unknown> {
	if (!isPlainObject(value))
		throw declarationError(
			"invalid-node",
			"wait must be an object { data?, validate?, deadline? }",
			at,
		);
	const extra = Object.keys(value).filter((key) => !WAIT_KEYS.includes(key));
	if (extra.length > 0)
		throw declarationError(
			"invalid-option",
			`unknown key ${extra.map((key) => JSON.stringify(key)).join(", ")} (wait accepts ${WAIT_KEYS.join(", ")})`,
			at,
		);
	return value;
}

const isValidate = (value: unknown): value is (raw: unknown) => unknown =>
	typeof value === "function";

/** data and validate, when given: functions, and not async in a sync pipe. */
function functionsOf(
	body: Record<string, unknown>,
	at: At,
): Pick<WaitNode, "data" | "validate"> {
	const out: { -readonly [K in "data" | "validate"]?: WaitNode[K] } = {};
	const { data, validate } = body;
	if (data !== undefined) {
		needFunction(data, at, "wait.data");
		noAsyncInSync(data, at, "wait.data");
		out.data = data;
	}
	if (isStandardSchema(validate))
		out.validate = waitValidate(validate, at.path);
	else if (validate !== undefined) {
		if (!isValidate(validate))
			throw declarationError(
				"invalid-node",
				"wait.validate must be a function or a Standard Schema",
				at,
			);
		noAsyncInSync(validate, at, "wait.validate");
		out.validate = validate;
	}
	return out;
}

function deadlineOf(value: unknown, at: At): { deadline?: number } {
	if (value === undefined) return {};
	if (!(typeof value === "number" && Number.isFinite(value) && value >= 0))
		throw declarationError(
			"invalid-option",
			"wait.deadline must be a number of ms >= 0",
			at,
		);
	return { deadline: value };
}

/**
 * { sleep: { for: ms } | { sleep: { until: (state, ctx) => time } } }: a wait that wakes up by itself. It always
 * suspends; a resume from its time on completes it with the time it woke up, a signal wakes it early.
 */
export function compileSleep(value: Record<string, unknown>, at: At): WaitNode {
	const body = value.sleep;
	const keys = isPlainObject(body) ? Object.keys(body) : [];
	if (
		!isPlainObject(body) ||
		keys.length !== 1 ||
		(keys[0] !== "for" && keys[0] !== "until")
	)
		throw declarationError(
			"invalid-node",
			"sleep must be { for: ms } or { until: (state) => time }",
			at,
		);
	let wake: NonNullable<WaitNode["wake"]>;
	if (keys[0] === "for") {
		const ms = body.for;
		if (!(typeof ms === "number" && Number.isFinite(ms) && ms >= 0))
			throw declarationError(
				"invalid-option",
				"sleep.for must be a number of ms >= 0",
				at,
			);
		wake = { for: ms };
	} else {
		needFunction(body.until, at, "sleep.until");
		noAsyncInSync(body.until, at, "sleep.until");
		wake = { until: body.until };
	}
	return finish(
		{ kind: "wait", name: at.name, path: at.path, mode: at.mode, wake },
		value,
	);
}

export function compileWait(value: Record<string, unknown>, at: At): WaitNode {
	const body = bodyOf(value.wait, at);
	return finish(
		{
			kind: "wait",
			name: at.name,
			path: at.path,
			mode: at.mode,
			...functionsOf(body, at),
			...deadlineOf(body.deadline, at),
		},
		value,
	);
}
