/**
 * The monitor: an observer that keeps, in memory, the state of the last runs it saw, built from events
 * alone. It answers which steps exist, which ran, where a run is, which case a strategy chose, how many
 * attempts a node took, and where it failed. renderTree and toMermaid read the RunView it returns.
 * Layer: observe.
 */
import type { Description } from "../domain/node";
import { lastSegment, parentPath } from "../domain/path";
import type { Mode, NodeKind, NodeStatus, Observer, PipeEvent } from "../types";
import { mergedChildren } from "./tree";

/** The status of a run in a monitor. */
export type RunStatus = "running" | "ok" | "error" | "aborted";

/** A node of a run as the monitor sees it: the static tree, filled in from the events. */
export interface MonitorNode {
	/** Full path of the node ("" for the root). */
	readonly path: string;
	/** The node's key; for the root, the pipe name. */
	readonly name: string;
	/** Kind of the outer node of a fused chain (a `when` and its target share one node). */
	readonly kind: NodeKind;
	/** Mode of the pipe the node belongs to. */
	readonly mode: Mode;
	/** "pending" until it starts, then running and how it ended. */
	readonly status: NodeStatus;
	/** 0 while pending; the highest attempt seen. */
	readonly attempts: number;
	/** Strategy: the chosen case key. */
	readonly choice?: string;
	/** Strategy: the declared cases. */
	readonly cases?: readonly string[];
	/** `at` of the last node:start. */
	readonly startedAt?: number;
	/** `at` of its node:end. */
	readonly endedAt?: number;
	/** From node:end. */
	readonly duration?: number;
	/** Present (`"input" in node`) only when the run captured it. */
	readonly input?: unknown;
	/** Present (`"output" in node`) only when the run captured it. */
	readonly output?: unknown;
	/** The error the node ended with. */
	readonly error?: unknown;
	/** Nodes below this one, in order. */
	readonly children: readonly MonitorNode[];
}

/** A run kept by a monitor, without its tree. */
export interface RunSummary {
	/** Id of the run. */
	readonly runId: string;
	/** Name of the pipe. */
	readonly pipe: string;
	/** "async" or "sync". */
	readonly mode: Mode;
	/** "running" until run:end, then how it ended. */
	readonly status: RunStatus;
	/** True when the run resumed from a snapshot. */
	readonly resumed: boolean;
	/** `at` of run:start. */
	readonly startedAt: number;
	/** `at` of run:end. */
	readonly endedAt?: number;
	/** From run:end. */
	readonly duration?: number;
}

/** A run kept by a monitor, with its tree: monitor.get(runId); renderTree and toMermaid draw it. */
export interface RunView extends RunSummary {
	/** Path ""; its status mirrors the run's. */
	readonly root: MonitorNode;
	/** From run:end. */
	readonly error?: unknown;
	/** Path of the first node:end with status error or timeout (the deepest one). */
	readonly failedAt?: string;
	/** The deepest running paths, in start order; the same as current(runId). */
	readonly current: readonly string[];
}

/** Options of monitor(). */
export interface MonitorOptions {
	/** How many runs to keep. Default 100. An integer >= 1, otherwise RangeError. */
	readonly limit?: number;
	/** Pipes whose description is used when a run:start carries none. Matched by name. */
	readonly pipes?: readonly {
		readonly name: string;
		describe(): Description;
	}[];
}

/** An observer that keeps the last runs in memory; give it in `observers` and query it. */
export interface Monitor extends Observer {
	(event: PipeEvent): void;
	/** Summaries of the kept runs, oldest first. */
	runs(): RunSummary[];
	/** A copy of the run's tree; undefined when unknown or already evicted. */
	get(runId: string): RunView | undefined;
	/** Paths of the deepest running nodes, in start order. [] when finished; undefined when unknown. */
	current(runId: string): string[] | undefined;
	/** Called after the event was applied. Returns the function that cancels the subscription. */
	subscribe(listener: (event: PipeEvent) => void): () => void;
}

// ---------- implementation ----------

type Writable<T> = { -readonly [K in keyof T]: T[K] };

interface Node extends Writable<Omit<MonitorNode, "children" | "cases">> {
	cases?: readonly string[];
	children: Node[];
	parent?: Node;
}

interface RunState extends Writable<Omit<RunView, "root" | "current">> {
	root: Node;
	nodes: Map<string, Node>;
}

const DEFAULT_LIMIT = 100;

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

function build(d: Description, nodes: Map<string, Node>, parent?: Node): Node {
	const node: Node = {
		path: d.path,
		name: d.name,
		kind: d.kind,
		mode: d.mode,
		status: "pending",
		attempts: 0,
		children: [],
	};
	if (parent) node.parent = parent;
	const cases = casesOf(d);
	if (cases) node.cases = cases;
	if (!nodes.has(d.path)) nodes.set(d.path, node);
	for (const child of mergedChildren(d))
		node.children.push(build(child, nodes, node));
	return node;
}

/** Back to pending, as before the node ever started. */
function reset(node: Node): void {
	node.status = "pending";
	node.attempts = 0;
	delete node.choice;
	delete node.startedAt;
	delete node.endedAt;
	delete node.duration;
	delete node.input;
	delete node.output;
	delete node.error;
}

function eachBelow(node: Node, visit: (node: Node) => void): void {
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
	if (node.startedAt !== undefined) out.startedAt = node.startedAt;
	if (node.endedAt !== undefined) out.endedAt = node.endedAt;
	if (node.duration !== undefined) out.duration = node.duration;
	if ("input" in node) out.input = node.input;
	if ("output" in node) out.output = node.output;
	if ("error" in node) out.error = node.error;
	out.children = node.children.map(copy);
	return out;
}

function summary(run: RunState): RunSummary {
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
function currentOf(run: RunState): string[] {
	if (run.status !== "running") return [];
	const found: { node: Node; order: number }[] = [];
	let order = 0;
	const visit = (node: Node): boolean => {
		const mine = order++;
		let below = false;
		for (const child of node.children) if (visit(child)) below = true;
		const running = node.status === "running";
		if (running && !below && node !== run.root)
			found.push({ node, order: mine });
		return running || below;
	};
	visit(run.root);
	found.sort(
		(a, b) =>
			(a.node.startedAt ?? 0) - (b.node.startedAt ?? 0) || a.order - b.order,
	);
	return found.map((entry) => entry.node.path);
}

/**
 * A monitor: an observer that keeps the state of the last runs in memory (100 by default; the oldest
 * finished run is evicted first). Give it in `observers` and ask it get(runId), runs(), current(runId).
 * The tree comes from the description that run:start carries (or from options.pipes); captured values
 * are kept by reference, not cloned.
 * @example
 * const watch = monitor();
 * await checkout.run(input, { observers: [watch], runId: "r1" });
 * watch.current("r1"); // [] once finished; the deepest running paths while it runs
 * console.log(renderTree(checkout.describe(), watch.get("r1")));
 */
export function monitor(options: MonitorOptions = {}): Monitor {
	const limit = options.limit ?? DEFAULT_LIMIT;
	if (!(Number.isInteger(limit) && limit >= 1)) {
		throw new RangeError("monitor: limit must be an integer >= 1");
	}
	const pipes = options.pipes ?? [];
	const runs = new Map<string, RunState>();
	const listeners = new Set<(event: PipeEvent) => void>();

	const nodeAt = (
		run: RunState,
		path: string,
		name?: string,
		kind?: NodeKind,
	): Node => {
		const found = run.nodes.get(path);
		if (found) return found;
		// A path the description does not know (lazy mode, or a node swapped by replace).
		const parent = nodeAt(run, parentPath(path) ?? "");
		const node: Node = {
			path,
			name: name ?? lastSegment(path),
			kind: kind ?? "step",
			mode: parent.mode,
			status: "pending",
			attempts: 0,
			children: [],
			parent,
		};
		parent.children.push(node);
		run.nodes.set(path, node);
		return node;
	};

	const start = (event: Extract<PipeEvent, { type: "run:start" }>) => {
		const old = runs.get(event.runId);
		if (old && old.status === "running" && old.pipe !== event.pipe) return; // a nested pipe
		if (old) runs.delete(event.runId);
		if (runs.size >= limit) {
			let evict: string | undefined;
			for (const [id, run] of runs) {
				if (run.status !== "running") {
					evict = id;
					break;
				}
			}
			runs.delete(evict ?? (runs.keys().next().value as string));
		}
		const description =
			event.description ?? pipes.find((p) => p.name === event.pipe)?.describe();
		const nodes = new Map<string, Node>();
		const root: Node = description
			? build(description, nodes)
			: {
					path: "",
					name: event.pipe,
					kind: "pipe",
					mode: event.mode,
					status: "pending",
					attempts: 0,
					children: [],
				};
		nodes.set("", root);
		root.status = "running";
		root.startedAt = event.at;
		runs.set(event.runId, {
			runId: event.runId,
			pipe: event.pipe,
			mode: event.mode,
			status: "running",
			resumed: event.resumed,
			startedAt: event.at,
			root,
			nodes,
		});
	};

	const apply = (event: PipeEvent) => {
		if (event.type === "run:start") return start(event);
		const run = runs.get(event.runId);
		if (!run) return;
		switch (event.type) {
			case "node:start": {
				const node = nodeAt(run, event.path, event.name, event.kind);
				node.status = "running";
				node.attempts = Math.max(node.attempts, event.attempt);
				node.startedAt = event.at;
				if (event.attempt > 1) {
					delete node.output;
					delete node.error;
					delete node.duration;
					delete node.endedAt;
				}
				if ("input" in event) node.input = event.input;
				return;
			}
			case "node:retry": {
				const node = nodeAt(run, event.path);
				node.attempts = Math.max(node.attempts, event.attempt);
				node.error = event.error;
				eachBelow(node, reset);
				return;
			}
			case "node:choice": {
				const node = nodeAt(run, event.path);
				node.choice = event.choice;
				const chosen =
					node.children.find(
						(c) => c.path === `${event.path}:${event.choice}`,
					) ?? node.children.find((c) => c.path === `${event.path}:otherwise`);
				for (const child of node.children) {
					if (child === chosen) continue;
					child.status = "skipped";
					eachBelow(child, (below) => {
						below.status = "skipped";
					});
				}
				return;
			}
			case "node:end": {
				const node = nodeAt(run, event.path);
				node.status = event.status;
				node.duration = event.duration;
				node.endedAt = event.at;
				node.attempts = Math.max(node.attempts, event.attempt);
				if ("output" in event) node.output = event.output;
				if ("error" in event) node.error = event.error;
				if (event.status === "skipped") {
					eachBelow(node, (below) => {
						if (below.status === "pending") below.status = "skipped";
					});
				} else if (event.status === "restored") {
					// A node restored whole never runs its descendants: they are restored with it, and shown
					// like the other restored nodes (duration 0).
					eachBelow(node, (below) => {
						if (below.status !== "pending") return;
						below.status = "restored";
						below.duration = 0;
						below.endedAt = event.at;
					});
				}
				if (
					(event.status === "error" || event.status === "timeout") &&
					run.failedAt === undefined
				) {
					run.failedAt = event.path;
				}
				return;
			}
			case "run:end": {
				if (event.pipe !== run.pipe || run.status !== "running") return;
				run.status = event.status;
				run.duration = event.duration;
				run.endedAt = event.at;
				if ("error" in event) run.error = event.error;
				const root = run.root;
				root.status = event.status;
				root.duration = event.duration;
				root.endedAt = event.at;
				if ("error" in event) root.error = event.error;
				eachBelow(root, (node) => {
					if (node.status === "running") node.status = "aborted";
				});
				return;
			}
		}
	};

	const observer = (event: PipeEvent): void => {
		try {
			apply(event);
		} catch {
			// A malformed event never breaks the run that emitted it.
		}
		for (const listener of [...listeners]) {
			try {
				listener(event);
			} catch {
				// A listener never breaks the monitor nor the run.
			}
		}
	};

	return Object.assign(observer, {
		runs: () => [...runs.values()].map(summary),
		get(runId: string): RunView | undefined {
			const run = runs.get(runId);
			if (!run) return undefined;
			const view: Writable<RunView> = {
				...summary(run),
				root: copy(run.root),
				current: currentOf(run),
			};
			if ("error" in run) view.error = run.error;
			if (run.failedAt !== undefined) view.failedAt = run.failedAt;
			return view;
		},
		current(runId: string): string[] | undefined {
			const run = runs.get(runId);
			return run ? currentOf(run) : undefined;
		},
		subscribe(listener: (event: PipeEvent) => void): () => void {
			const own = (event: PipeEvent) => listener(event);
			listeners.add(own);
			return () => {
				listeners.delete(own);
			};
		},
	});
}
