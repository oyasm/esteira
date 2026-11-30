/**
 * Small pure helpers of the views: the node symbols (the same as renderTree), durations, times and safe JSON.
 * The symbols, duration and itemProgress repeat src/observe/format.ts on purpose (the core does not export
 * them); format.test.ts checks them against the output of renderTree. Layer: dashboard
 */
import type { RunView } from "@esteira/core/observe";

type NodeView = RunView["root"];

/** The symbol of each node status, the same ones renderTree prints. */
export const SYMBOLS: Record<NodeView["status"], string> = {
	pending: "·",
	running: "▶",
	ok: "✓",
	error: "✗",
	aborted: "⊘",
	timeout: "⏱",
	skipped: "–",
	restored: "↺",
	suspended: "⏸",
	undone: "↶",
};

/** "250ms" below a second, "1.5s" from there on. */
export function duration(ms: number): string {
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** A clock time in ms as a date and time when it looks like epoch ms, otherwise as plain ms. */
export function timeLabel(ms: number): string {
	const EPOCH_MS_FLOOR = 1e12;
	return ms >= EPOCH_MS_FLOOR
		? new Date(ms).toISOString().replace("T", " ").slice(0, 19)
		: `${ms}ms`;
}

/** "3/5": the items of a map that ended well, out of its list; undefined before the list is known. */
export function itemProgress(node: NodeView): string | undefined {
	if (node.items === undefined) return undefined;
	const done = node.children.filter((item) =>
		["ok", "restored", "skipped"].includes(item.status),
	).length;
	return `${done}/${node.items}`;
}

/** JSON text of any value, with 2 spaces; never throws (a cycle or a bigint is shown as text). */
export function show(value: unknown): string {
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/** A one-line text for an error value of a view (an Error, an ErrorInfo or anything else). */
export function errorText(error: unknown): string {
	if (typeof error === "object" && error !== null && "message" in error) {
		const name = "name" in error ? String(error.name) : "Error";
		return `${name}: ${String(error.message)}`;
	}
	return String(error);
}
