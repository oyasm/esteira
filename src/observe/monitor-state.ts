/**
 * The monitor's mutable state of one run (a tree of nodes filled in by events) and the readers that turn it
 * into the public views. Layer: observe.
 */
import type { Description } from "../domain/node";
import { lastSegment, parentPath } from "../domain/path";
import type { NodeKind, PipeEvent } from "../types";
import type { MonitorNode, RunSummary, RunView } from "./monitor-types";
import { mergedChildren } from "./tree";

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export interface Node
	extends Writable<Omit<MonitorNode, "children" | "cases">> {
	cases?: readonly string[];
	children: Node[];
	parent?: Node;
}

export interface RunState extends Writable<Omit<RunView, "root" | "current">> {
	root: Node;
	nodes: Map<string, Node>;
}

/** The cases of a fused chain (a strategy may be the target of a when). */
function casesOf(d: Description): readonly string[] | undefined {
	for (let at: Description | undefined = d; at; ) {
		if (at.cases) return at.cases;
		const only: Description | undefined =
			at.children.length === 1 ? at.children[0] : undefined;
		at = only && only.path === at.path ? only : undefined;
	}
	return undefined;
}

function pendingNode(
	path: string,
	name: string,
	kind: NodeKind,
	mode: Node["mode"],
): Node {
	return {
		path,
		name,
		kind,
		mode,
		status: "pending",
		attempts: 0,
		children: [],
	};
}

function build(d: Description, nodes: Map<string, Node>, parent?: Node): Node {
	const node = pendingNode(d.path, d.name, d.kind, d.mode);
	if (parent) node.parent = parent;
	const cases = casesOf(d);
	if (cases) node.cases = cases;
	if (!nodes.has(d.path)) nodes.set(d.path, node);
	// The items of a map come from the events of the run; its template child "~" is not a node of the run.
	if (d.kind === "map") return node;
	for (const child of mergedChildren(d)) {
		node.children.push(build(child, nodes, node));
	}
	return node;
}

/** The state of a run that has just started; without a description the tree holds only the root. */
export function newRun(
	event: Extract<PipeEvent, { type: "run:start" }>,
	description: Description | undefined,
): RunState {
	const nodes = new Map<string, Node>();
	const root = description
		? build(description, nodes)
		: pendingNode("", event.pipe, "pipe", event.mode);
	nodes.set("", root);
	root.status = "running";
	root.startedAt = event.at;
	return {
		runId: event.runId,
		pipe: event.pipe,
		mode: event.mode,
		status: "running",
		resumed: event.resumed,
		startedAt: event.at,
		root,
		nodes,
	};
}

/** The node at a path, created under its parent when the description does not know it (lazy mode, replace). */
export function nodeAt(
	run: RunState,
	path: string,
	name?: string,
	kind?: NodeKind,
): Node {
	const found = run.nodes.get(path);
	if (found) return found;
	const parent = nodeAt(run, parentPath(path) ?? "");
	const node = pendingNode(
		path,
		name ?? lastSegment(path),
		kind ?? "step",
		parent.mode,
	);
	node.parent = parent;
	parent.children.push(node);
	run.nodes.set(path, node);
	return node;
}

/** Back to pending, as before the node ever started. */
export function reset(node: Node): void {
	node.status = "pending";
	node.attempts = 0;
	delete node.choice;
	delete node.items;
	delete node.startedAt;
	delete node.endedAt;
	delete node.duration;
	delete node.input;
	delete node.output;
	delete node.error;
}

/** Forgets the children of a node and everything below them (the items of a map whose list is new). */
export function dropChildren(run: RunState, node: Node): void {
	eachBelow(node, (below) => {
		if (run.nodes.get(below.path) === below) run.nodes.delete(below.path);
	});
	node.children = [];
}

export function eachBelow(node: Node, visit: (node: Node) => void): void {
	for (const child of node.children) {
		visit(child);
		eachBelow(child, visit);
	}
}

function copy(node: Node): MonitorNode {
	const out: Writable<MonitorNode> = {
		path: node.path,
		name: node.name,
		kind: node.kind,
		mode: node.mode,
		status: node.status,
		attempts: node.attempts,
		children: [],
	};
	if (node.choice !== undefined) out.choice = node.choice;
	if (node.cases !== undefined) out.cases = node.cases.slice();
	if (node.items !== undefined) out.items = node.items;
	if (node.startedAt !== undefined) out.startedAt = node.startedAt;
	if (node.endedAt !== undefined) out.endedAt = node.endedAt;
	if (node.duration !== undefined) out.duration = node.duration;
	if ("input" in node) out.input = node.input;
	if ("output" in node) out.output = node.output;
	if ("error" in node) out.error = node.error;
	out.children = node.children.map(copy);
	return out;
}

export function summary(run: RunState): RunSummary {
	const out: Writable<RunSummary> = {
		runId: run.runId,
		pipe: run.pipe,
		mode: run.mode,
		status: run.status,
		resumed: run.resumed,
		startedAt: run.startedAt,
	};
	if (run.endedAt !== undefined) out.endedAt = run.endedAt;
	if (run.duration !== undefined) out.duration = run.duration;
	return out;
}

/** The deepest running nodes but the root, by start time, ties in tree order. */
export function currentOf(run: RunState): string[] {
	if (run.status !== "running") return [];
	const found: { node: Node; order: number }[] = [];
	let order = 0;
	const visit = (node: Node): boolean => {
		const mine = order++;
		let below = false;
		for (const child of node.children) if (visit(child)) below = true;
		const running = node.status === "running";
		if (running && !below && node !== run.root) {
			found.push({ node, order: mine });
		}
		return running || below;
	};
	visit(run.root);
	found.sort(
		(a, b) =>
			(a.node.startedAt ?? 0) - (b.node.startedAt ?? 0) || a.order - b.order,
	);
	return found.map((entry) => entry.node.path);
}

/** A copy of the run with its tree, safe to hand out. */
export function viewOf(run: RunState): RunView {
	const view: Writable<RunView> = {
		...summary(run),
		root: copy(run.root),
		current: currentOf(run),
	};
	if ("error" in run) view.error = run.error;
	if (run.failedAt !== undefined) view.failedAt = run.failedAt;
	return view;
}
