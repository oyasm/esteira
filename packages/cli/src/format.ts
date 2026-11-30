/**
 * Text for the terminal: errors with where they happened (failureOf), waits, values as JSON. Errors are
 * recognized by shape as well as by class, so a pipe built by another copy of esteira still prints well.
 * Layer: cli
 */
import { failureOf } from "@esteira/core";
import { en, type Messages } from "./i18n/en";

/** JSON that survives what JSON.stringify drops or throws on: errors, bigints, Maps, Sets, cycles. */
/** pretty: indented (the default) or one line. */
export function toJSON(value: unknown, pretty = true): string {
	const seen = new WeakSet<object>();
	const text = JSON.stringify(
		value,
		(_key, v: unknown) => {
			if (typeof v === "bigint") return `${v}n`;
			if (v instanceof Error) return { name: v.name, message: v.message };
			if (v instanceof Map) return Object.fromEntries(v);
			if (v instanceof Set) return [...v];
			if (v !== null && typeof v === "object") {
				if (seen.has(v)) return "[circular]";
				seen.add(v);
			}
			return v;
		},
		pretty ? 2 : undefined,
	);
	return text === undefined ? "undefined" : text;
}

interface ErrorLike {
	name?: unknown;
	message?: unknown;
	code?: unknown;
	details?: unknown;
	stack?: unknown;
}

const isEsteiraError = (e: ErrorLike) =>
	e.name === "EsteiraError" && typeof e.code === "string";

/** Details of an EsteiraError worth printing: the snapshot and the waits of "suspended" are too long. */
function details(e: ErrorLike): string | undefined {
	if (!e.details || typeof e.details !== "object") return undefined;
	const {
		snapshot: _s,
		waits: _w,
		...rest
	} = e.details as Record<string, unknown>;
	return Object.keys(rest).length > 0 ? toJSON(rest, false) : undefined;
}

/** What failed and where, in parts: the head ("Name: message") and the lines under it. */
export function errorParts(
	error: unknown,
	m: Messages = en,
): { head: string; lines: string[]; stack?: string } {
	const e = (error && typeof error === "object" ? error : {}) as ErrorLike;
	const head =
		typeof e.message === "string"
			? `${typeof e.name === "string" ? e.name : "Error"}: ${e.message}`
			: `${m.thrown}: ${toJSON(error, false)}`;
	const lines: string[] = [];
	if (isEsteiraError(e)) {
		const more = details(e);
		lines.push(
			`${m.code}: ${String(e.code)}${more ? `  ${m.details}: ${more}` : ""}`,
		);
	}
	const where = failureOf(error);
	if (where) {
		lines.push(
			`${m.at}: ${where.pipe} › ${where.path === "" ? m.root : where.path}  ${m.attempt} ${where.attempt}  ${m.phase} ${where.phase}`,
		);
		for (const failed of where.compensation ?? [])
			lines.push(
				`${m.undoFailed}: ${failed.path}: ${errorParts(failed.error, m).head}`,
			);
	}
	return typeof e.stack === "string"
		? { head, lines, stack: e.stack }
		: { head, lines };
}

/** The lines that tell what failed and where. */
export function formatError(
	error: unknown,
	stack = false,
	m: Messages = en,
): string[] {
	const parts = errorParts(error, m);
	const lines = [`✗ ${parts.head}`, ...parts.lines.map((line) => `  ${line}`)];
	if (stack && parts.stack) lines.push(parts.stack);
	return lines;
}

/** A wait as one line: path, token, deadline and data. */
export function formatWait(wait: {
	path: string;
	token: string;
	data?: unknown;
	deadline?: number;
}): string {
	const parts = [`⏸ ${wait.path}`, `token=${wait.token}`];
	if (wait.deadline !== undefined)
		parts.push(`deadline=${new Date(wait.deadline).toISOString()}`);
	if (wait.data !== undefined) parts.push(`data=${toJSON(wait.data, false)}`);
	return parts.join("  ");
}
