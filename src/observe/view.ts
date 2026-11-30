/**
 * The pure reducer of the monitor, for hosts that keep a RunView of their own (a UI): createRunView builds the
 * pending view of a pipe from its description and applyEvent folds one event into a view, giving a new one.
 * It shares the fold with monitor(), so both show the same run. Layer: observe.
 */
import type { Description } from "../domain/node";
import type { PipeEvent } from "../types";
import { foldEvent } from "./apply-event";
import type { RunView } from "./monitor";
import { type Node, newRun, type RunState, viewOf } from "./monitor-state";
import type { MonitorNode } from "./monitor-types";

/** A mutable copy of a public node (and of everything below it), registered by path like the monitor does. */
function nodeOf(
	source: MonitorNode,
	nodes: Map<string, Node>,
	parent?: Node,
): Node {
	const { children, ...own } = source;
	const node: Node = { ...own, children: [] };
	if (parent) node.parent = parent;
	if (!nodes.has(node.path)) nodes.set(node.path, node);
	node.children = children.map((child) => nodeOf(child, nodes, node));
	return node;
}

function stateOf(view: RunView): RunState {
	const { root, current: _current, ...header } = view;
	const nodes = new Map<string, Node>();
	const tree = nodeOf(root, nodes);
	nodes.set("", tree);
	return { ...header, root: tree, nodes };
}

/**
 * The view of a run that has not started: the tree of the description, every node pending. Give it the
 * run's events with applyEvent; the first run:start sets the run id, the mode and the start time.
 * @param runId - Id of the run the view follows; "" adopts the id of the first run:start.
 * @see README "Observing a run"
 * @example
 * let view = createRunView(checkout.describe());
 * for (const event of events) view = applyEvent(view, event);
 */
export function createRunView(description: Description, runId = ""): RunView {
	const start: Extract<PipeEvent, { type: "run:start" }> = {
		type: "run:start",
		runId,
		pipe: description.name,
		mode: description.mode,
		resumed: false,
		at: 0,
	};
	return viewOf(newRun(start, description));
}

function restart(
	view: RunView,
	event: Extract<PipeEvent, { type: "run:start" }>,
): RunView {
	if (event.pipe !== view.pipe) return view; // a nested pipe
	// only an unbound view ("") adopts the first run; a bound one ignores the start of another run
	if (view.runId !== "" && event.runId !== view.runId) return view;
	const run = stateOf(view);
	run.runId = event.runId;
	run.mode = event.mode;
	run.resumed = event.resumed;
	run.startedAt = event.at;
	run.status = "running";
	run.root.status = "running";
	run.root.startedAt = event.at;
	return viewOf(run);
}

/**
 * Folds one event into a view and gives the new view; the one it got is not changed. Events of another run,
 * and malformed ones, leave the view as it was.
 * @see README "Observing a run"
 * @example
 * const next = applyEvent(view, { type: "run:end", runId: "r1", pipe: "checkout", status: "ok", duration: 5, at: 5 });
 */
export function applyEvent(view: RunView, event: PipeEvent): RunView {
	if (event.type === "run:start") return restart(view, event);
	if (event.runId !== view.runId) return view;
	const run = stateOf(view);
	try {
		foldEvent(run, event);
	} catch {
		return view;
	}
	return viewOf(run);
}
