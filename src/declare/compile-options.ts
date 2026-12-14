/**
 * Shared pieces of compilation: the declaration error, name validation, the position a node is compiled at,
 * the function guards, and the validation of the policy of a { run } node (retry, timeout, capture, codec,
 * snapshot) into the compiled StepOptions. Layer: declare.
 */

import { type DeclarationCode, EsteiraError } from "../domain/errors";
import type {
	CompiledNode,
	Mode,
	NodeFn,
	Redact,
	StepOptions,
	UndoFn,
} from "../domain/node";
import { type NameRole, nameProblem } from "../domain/path";
import type { Codec } from "../types";
import { refOf } from "./nodes";

/** @internal Builds the EsteiraError "declaration" thrown where a pipe is declared. */
export function declarationError(
	code: DeclarationCode,
	message: string,
	info: { pipe?: string; path?: string } = {},
): EsteiraError<"declaration"> {
	const pipe = info.pipe ?? "";
	const path = info.path ?? "";
	const where = [pipe && `pipe "${pipe}"`, path && `at "${path}"`]
		.filter(Boolean)
		.join(" ");
	return new EsteiraError(
		"declaration",
		{ code, pipe, path },
		`esteira: ${message}${where ? ` (${where})` : ""}`,
	);
}

/** @internal Throws EsteiraError "declaration" for a malformed or reserved name. Case names may be "input" or "parallel". */
export function validateName(
	name: unknown,
	pipe: string,
	kind: NameRole,
	path: string = String(name),
): void {
	const problem = nameProblem(name, kind);
	if (problem)
		throw declarationError(problem.code, problem.message, { pipe, path });
}

/** Where a node is compiled: the pipe, its key, its path and the mode of the enclosing pipe. */
export interface At {
	/** Name of the pipe whose declaration is being compiled (for errors). */
	readonly pipe: string;
	readonly name: string;
	readonly path: string;
	/** Mode of the enclosing pipe. */
	readonly mode: Mode;
}

/** An object that is not null: the shape every literal node and policy value is checked from. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** A function value, typed as the node function it becomes: typeof is all JavaScript can check. */
export function isNodeFn<Out = unknown>(value: unknown): value is NodeFn<Out> {
	return typeof value === "function";
}

export function needFunction<Out = unknown>(
	value: unknown,
	at: At,
	what: string,
): asserts value is NodeFn<Out> {
	if (!isNodeFn<Out>(value)) {
		throw declarationError("invalid-node", `${what} must be a function`, at);
	}
}

function isAsyncFunction(fn: unknown): boolean {
	return typeof fn === "function" && fn.constructor?.name === "AsyncFunction";
}

export function noAsyncInSync(fn: unknown, at: At, what: string): void {
	if (at.mode === "sync" && isAsyncFunction(fn)) {
		throw declarationError(
			"async-in-sync",
			`a sync pipe cannot have an async ${what}`,
			at,
		);
	}
}

const invalid = (message: string, at: At): never => {
	throw declarationError("invalid-option", message, at);
};

const isCount = (n: unknown, min: number): n is number =>
	typeof n === "number" && Number.isInteger(n) && n >= min;

const isDelay = (n: unknown): n is number | ((attempt: number) => number) =>
	typeof n === "function" ||
	(typeof n === "number" && Number.isFinite(n) && n >= 0);

const isRetryWhen = (value: unknown): value is (error: unknown) => boolean =>
	typeof value === "function";

const isRedact = (value: unknown): value is Redact =>
	typeof value === "function";

const isEncode = (value: unknown): value is (value: unknown) => unknown =>
	typeof value === "function";

const isCodec = (value: unknown): value is Codec =>
	isRecord(value) &&
	typeof value.encode === "function" &&
	typeof value.decode === "function";

type Policy = StepOptions<unknown, unknown>;
type Raw = Record<string, unknown>;

function compileRetry(node: Raw, at: At): Policy {
	const retry = node.retry;
	if (retry === undefined) return {};
	if (!isRecord(retry))
		return invalid("retry must be { times, delay?, when?, until? }", at);
	const { times, delay, when, until, ...rest } = retry;
	if (Object.keys(rest).length > 0)
		invalid(`unknown retry key ${Object.keys(rest).join(", ")}`, at);
	if (!isCount(times, 0))
		return invalid("retry.times must be an integer >= 0", at);
	if (delay !== undefined && at.mode === "sync") {
		throw declarationError(
			"sync-delay",
			"a sync pipe retries at once: retry.delay is not accepted",
			at,
		);
	}
	if (delay !== undefined && !isDelay(delay))
		invalid("retry.delay must be a number >= 0 or a function", at);
	if (when !== undefined && !isRetryWhen(when))
		invalid("retry.when must be a function", at);
	if (until !== undefined && typeof until !== "function")
		invalid("retry.until must be a function", at);
	return {
		retry: {
			times,
			...(isDelay(delay) ? { delay } : {}),
			...(isRetryWhen(when) ? { when } : {}),
			...(typeof until === "function"
				? { until: until as (output: unknown) => unknown }
				: {}),
		},
	};
}

const isMs = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && n > 0;

/** timeout: ms, or { ms, settle?: true } (settle unfolded into its own key). */
function compileTimeout(node: Raw, at: At): Policy {
	const timeout = node.timeout;
	if (timeout === undefined) return {};
	if (at.mode === "sync")
		throw declarationError("sync-timeout", "a sync pipe has no timeout", at);
	if (isMs(timeout)) return { timeout };
	if (!isRecord(timeout))
		return invalid("timeout must be a number > 0 or { ms, settle? }", at);
	const { ms, settle, ...rest } = timeout;
	if (Object.keys(rest).length > 0)
		invalid(`unknown timeout key ${Object.keys(rest).join(", ")}`, at);
	if (!isMs(ms)) return invalid("timeout.ms must be a number > 0", at);
	if (settle !== undefined && settle !== true)
		invalid("timeout.settle accepts only true", at);
	return settle === true ? { timeout: ms, timeoutSettle: true } : { timeout: ms };
}

function compileCapture(node: Raw, at: At): Policy {
	const capture = node.capture;
	if (capture === undefined) return {};
	if (capture !== false && !isRedact(capture))
		return invalid("capture must be false or a redact function", at);
	return { capture };
}

function compileCodec(node: Raw, at: At): Policy {
	const { codec, encode, decode } = node;
	if (codec !== undefined) {
		if (encode !== undefined || decode !== undefined)
			invalid("use codec or encode/decode, not both", at);
		if (!isCodec(codec))
			return invalid("codec must be codec(encode, decode)", at);
		return { encode: codec.encode, decode: codec.decode };
	}
	if (encode === undefined && decode === undefined) return {};
	if (!isEncode(encode) || !isEncode(decode))
		return invalid("encode and decode go together, both functions", at);
	return { encode, decode };
}

function compileSnapshot(node: Raw, at: At): Policy {
	if (node.snapshot === undefined) return {};
	if (node.snapshot !== false)
		return invalid("snapshot accepts only false", at);
	return { snapshot: false };
}

/** Validates the policy of a { run } node and returns it in its compiled form (codec unfolded). */
export function compileOptions(node: Raw, at: At): Policy | undefined {
	const options: Policy = {
		...compileRetry(node, at),
		...compileTimeout(node, at),
		...compileCapture(node, at),
		...compileCodec(node, at),
		...compileSnapshot(node, at),
	};
	return Object.keys(options).length > 0 ? options : undefined;
}

/**
 * The undo of a { run } or { pipe, from } node (saga): a function, synchronous in a sync pipe. Returned as a key
 * to spread into the compiled node, apart from the policy: it does not change how the node runs.
 */
export function compileUndo(node: Raw, at: At): { undo?: UndoFn } {
	const undo = node.undo;
	if (undo === undefined) return {};
	if (!isUndo(undo)) return invalid("undo must be a function", at);
	noAsyncInSync(undo, at, "undo");
	return { undo };
}

const isUndo = (value: unknown): value is UndoFn => typeof value === "function";

/** Freezes a compiled node, with the registry name its value was marked with (JSON), if any. */
export function finish<N extends CompiledNode>(node: N, value: unknown): N {
	const ref = refOf(value);
	return Object.freeze(ref === undefined ? node : { ...node, ref });
}
