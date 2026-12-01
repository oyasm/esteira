/**
 * renderTree: the description of a pipe as text, with the state of a run when there is one. Pure.
 * Layer: observe.
 */
import type { NodeStatus } from "../domain/context";
import type { Description, NodeKind } from "../domain/node";
import { duration, index, itemDone, itemProgress, NO_DURATION } from "./format";
import { OBSERVE_KINDS } from "./kinds";
import type { MonitorNode, RunView } from "./monitor-types";
import { kindChain, mergedChildren, mergedPolicy } from "./tree";

const SYMBOLS: Record<NodeStatus, string> = {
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

const MAX_ERROR = 80;

interface Shown {
	status: NodeStatus;
	duration?: number;
	attempts?: number;
	choice?: string;
	/** A map: "done/total" items. */
	items?: string;
	error?: unknown;
}

/** What the lines of one rendering share: the mode of the root pipe and the run's nodes by path. */
interface Scope {
	readonly mode: Description["mode"];
	readonly nodes?: ReadonlyMap<string, MonitorNode>;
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

/** The tags of a fused chain, outer first, then the mode when it differs from the root's and a kind shows it. */
function chainTags(
	kinds: readonly NodeKind[],
	otherMode: string | undefined,
): string[] {
	const tags: string[] = [];
	for (const kind of kinds) {
		const tag = OBSERVE_KINDS[kind].render.tag;
		if (tag !== undefined) tags.push(tag);
	}
	const showsMode = kinds.some((kind) => OBSERVE_KINDS[kind].render.showsMode);
	if (otherMode !== undefined && showsMode) tags.push(otherMode);
	return tags;
}

function withTags(head: string, tags: readonly string[]): string {
	return tags.length > 0 ? `${head} [${tags.join(" ")}]` : head;
}

function policyText(d: Description): string {
	const policy = mergedPolicy(d);
	if (!policy) return "";
	const parts: string[] = [];
	if (policy.retry !== undefined) parts.push(`retry=${policy.retry}`);
	if (policy.timeout !== undefined) parts.push(`timeout=${policy.timeout}ms`);
	if (policy.concurrency !== undefined) {
		parts.push(`concurrency=${policy.concurrency}`);
	}
	if (policy.settle) parts.push("settle");
	return parts.length > 0 ? `  ${parts.join(" ")}` : "";
}

function stateText(state: Shown): string {
	const extras: string[] = [];
	if (state.duration !== undefined && !NO_DURATION.includes(state.status)) {
		extras.push(duration(state.duration));
	}
	if (state.attempts !== undefined && state.attempts > 1) {
		extras.push(`attempts=${state.attempts}`);
	}
	if (state.choice !== undefined) extras.push(`→ ${state.choice}`);
	if (state.items !== undefined) extras.push(state.items);
	const failed = state.status === "error" || state.status === "timeout";
	if (failed && state.error !== undefined) {
		extras.push(errorLabel(state.error));
	}
	const head = `  ${SYMBOLS[state.status]} ${state.status}`;
	return extras.length > 0 ? `${head} ${extras.join(" ")}` : head;
}

function rootShown(run: RunView): Shown {
	const out: Shown = { status: run.status };
	if (run.duration !== undefined) out.duration = run.duration;
	if (run.error !== undefined) out.error = run.error;
	return out;
}

function nodeShown(found: MonitorNode | undefined): Shown {
	if (!found) return { status: "pending" };
	const out: Shown = { status: found.status, attempts: found.attempts };
	if (found.duration !== undefined) out.duration = found.duration;
	if (found.choice !== undefined) out.choice = found.choice;
	const items = itemProgress(found);
	if (items !== undefined) out.items = items;
	if (found.error !== undefined) out.error = found.error;
	return out;
}

function renderRoot(description: Description, run?: RunView): string {
	const label =
		OBSERVE_KINDS[description.kind].render.label ?? description.name;
	const tags = description.mode === "sync" ? ["sync"] : [];
	const head = withTags(label, tags) + policyText(description);
	return run ? head + stateText(rootShown(run)) : head;
}

function renderNode(
	d: Description,
	scope: Scope,
	needs?: readonly string[],
): string {
	const label = OBSERVE_KINDS[d.kind].render.label ?? d.name;
	const otherMode = d.mode !== scope.mode ? d.mode : undefined;
	const head = withTags(label, chainTags(kindChain(d), otherMode));
	const text =
		head +
		policyText(d) +
		(needs !== undefined && needs.length > 0
			? `  needs=${needs.join(",")}`
			: "");
	return scope.nodes
		? text + stateText(nodeShown(scope.nodes.get(d.path)))
		: text;
}

/** The description of a node moved from one path to another (the template of a map to one of its items). */
function relocate(d: Description, from: string, to: string): Description {
	return {
		...d,
		path: to + d.path.slice(from.length),
		children: d.children.map((child) => relocate(child, from, to)),
	};
}

/**
 * The children drawn under a node. A map in a run shows, in place of its template "~", the items that did not
 * end well (running, failed, aborted), each with the structure of the template; the others are counted on
 * the map's line ("3/5").
 */
function childrenOf(d: Description, scope: Scope): Description[] {
	const children = mergedChildren(d);
	const [template] = d.children;
	const run = scope.nodes?.get(d.path);
	if (d.kind !== "map" || template === undefined || run === undefined)
		return children;
	return run.children
		.filter((item) => !itemDone(item))
		.map((item) => ({
			...relocate(template, template.path, item.path),
			name: item.name,
		}));
}

function walk(
	d: Description,
	below: string,
	scope: Scope,
	lines: string[],
): void {
	const children = childrenOf(d, scope);
	const needs = d.kind === "parallel" ? mergedPolicy(d)?.needs : undefined;
	children.forEach((child, i) => {
		const last = i === children.length - 1;
		lines.push(
			below +
				(last ? "└─ " : "├─ ") +
				renderNode(child, scope, needs?.[child.name]),
		);
		walk(child, below + (last ? "   " : "│  "), scope, lines);
	});
}

/**
 * The tree, one node per line: name, [kinds], policies, and with a run its status, duration, attempts,
 * chosen case and error. A step that runs a pipe, or a `when` with its target, is one line. A map shows its
 * template "~" without a run; with a run, "done/total" items on its line and the items that did not end well.
 */
export function renderTree(description: Description, run?: RunView): string {
	const scope: Scope = { mode: description.mode };
	const lines = [renderRoot(description, run)];
	walk(
		description,
		"",
		run ? { ...scope, nodes: index(run.root) } : scope,
		lines,
	);
	return lines.join("\n");
}
