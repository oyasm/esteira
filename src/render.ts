/** renderTree: the description of a pipe as text, with the state of a run when there is one. Pure. */
import type { Description } from "./compile";
import type { MonitorNode, RunView } from "./monitor";
import { kindChain, mergedChildren, mergedPolicy } from "./tree";
import type { NodeStatus } from "./types";

const SYMBOLS: Record<NodeStatus, string> = {
	pending: "·",
	running: "▶",
	ok: "✓",
	error: "✗",
	aborted: "⊘",
	timeout: "⏱",
	skipped: "–",
	restored: "↺",
};

const NO_DURATION: readonly NodeStatus[] = ["pending", "running", "skipped"];
const MAX_ERROR = 80;

function duration(ms: number): string {
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function errorLabel(error: unknown): string {
	let text: string;
	if (error instanceof Error) {
		text = error.message ? `${error.name}: ${error.message}` : error.name;
	} else {
		text = String(error);
	}
	text = text.replace(/\r\n|\r|\n/g, " ");
	return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR - 1)}…` : text;
}

function index(root: MonitorNode, into = new Map<string, MonitorNode>()) {
	if (!into.has(root.path)) into.set(root.path, root);
	for (const child of root.children) index(child, into);
	return into;
}

interface Shown {
	status: NodeStatus;
	duration?: number;
	attempts?: number;
	choice?: string;
	error?: unknown;
}

/**
 * The tree, one node per line: name, [kinds], policies, and with a run its status, duration, attempts,
 * chosen case and error. A step that runs a pipe, or a `when` with its target, is one line.
 */
export function renderTree(description: Description, run?: RunView): string {
	const nodes = run ? index(run.root) : undefined;
	const lines: string[] = [];

	function shown(d: Description, root: boolean): Shown | undefined {
		if (!run || !nodes) return undefined;
		if (root) {
			const out: Shown = { status: run.status };
			if (run.duration !== undefined) out.duration = run.duration;
			if (run.error !== undefined) out.error = run.error;
			return out;
		}
		const found = nodes.get(d.path);
		if (!found) return { status: "pending" };
		const out: Shown = { status: found.status, attempts: found.attempts };
		if (found.duration !== undefined) out.duration = found.duration;
		if (found.choice !== undefined) out.choice = found.choice;
		if (found.error !== undefined) out.error = found.error;
		return out;
	}

	function text(d: Description, root: boolean): string {
		let out = d.kind === "parallel" ? "parallel" : d.name;
		const tags: string[] = [];
		const kinds = kindChain(d);
		if (root) {
			if (d.mode === "sync") tags.push("sync");
		} else {
			for (const kind of kinds) {
				if (kind !== "step" && kind !== "parallel") tags.push(kind);
			}
			if (kinds.includes("pipe") && d.mode !== description.mode) {
				tags.push(d.mode);
			}
		}
		if (tags.length > 0) out += ` [${tags.join(" ")}]`;
		const policy = mergedPolicy(d);
		if (policy) {
			const parts: string[] = [];
			if (policy.retry !== undefined) parts.push(`retry=${policy.retry}`);
			if (policy.timeout !== undefined)
				parts.push(`timeout=${policy.timeout}ms`);
			if (policy.concurrency !== undefined) {
				parts.push(`concurrency=${policy.concurrency}`);
			}
			if (parts.length > 0) out += `  ${parts.join(" ")}`;
		}
		const state = shown(d, root);
		if (state) {
			const extras: string[] = [];
			if (state.duration !== undefined && !NO_DURATION.includes(state.status)) {
				extras.push(duration(state.duration));
			}
			if (state.attempts !== undefined && state.attempts > 1) {
				extras.push(`attempts=${state.attempts}`);
			}
			if (state.choice !== undefined) extras.push(`→ ${state.choice}`);
			if (
				(state.status === "error" || state.status === "timeout") &&
				state.error !== undefined
			) {
				extras.push(errorLabel(state.error));
			}
			out += `  ${SYMBOLS[state.status]} ${state.status}`;
			if (extras.length > 0) out += ` ${extras.join(" ")}`;
		}
		return out;
	}

	function walk(d: Description, line: string, below: string, root: boolean) {
		lines.push(line + text(d, root));
		const children = mergedChildren(d);
		children.forEach((child, i) => {
			const last = i === children.length - 1;
			walk(
				child,
				below + (last ? "└─ " : "├─ "),
				below + (last ? "   " : "│  "),
				false,
			);
		});
	}

	walk(description, "", "", true);
	return lines.join("\n");
}
