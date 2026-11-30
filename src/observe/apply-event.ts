/**
 * applyEvent: folds one run event (anything but run:start) into the state of its run. It only mutates the
 * state it is given. Layer: observe.
 * @internal
 */
import type { PipeEvent } from "../types";
import {
	dropChildren,
	eachBelow,
	type Node,
	nodeAt,
	type RunState,
	reset,
} from "./monitor-state";

type Of<T extends PipeEvent["type"]> = Extract<PipeEvent, { type: T }>;

function onNodeStart(run: RunState, event: Of<"node:start">): void {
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
}

/** A map has its list: its items (children) start over, and count is kept. */
function onNodeItems(run: RunState, event: Of<"node:items">): void {
	const node = nodeAt(run, event.path);
	dropChildren(run, node);
	node.items = event.count;
}

function onNodeRetry(run: RunState, event: Of<"node:retry">): void {
	const node = nodeAt(run, event.path);
	node.attempts = Math.max(node.attempts, event.attempt);
	node.error = event.error;
	eachBelow(node, reset);
}

/** The case that ran, or the otherwise branch when the chosen key has no case of its own. */
function chosenChild(node: Node, choice: string): Node | undefined {
	return (
		node.children.find((c) => c.path === `${node.path}:${choice}`) ??
		node.children.find((c) => c.path === `${node.path}:otherwise`)
	);
}

function onNodeChoice(run: RunState, event: Of<"node:choice">): void {
	const node = nodeAt(run, event.path);
	node.choice = event.choice;
	const chosen = chosenChild(node, event.choice);
	for (const child of node.children) {
		if (child === chosen) continue;
		child.status = "skipped";
		eachBelow(child, (below) => {
			below.status = "skipped";
		});
	}
}

/** Descendants that never started follow the ending of their ancestor (skipped or restored whole). */
function settleBelow(node: Node, event: Of<"node:end">): void {
	if (event.status === "skipped") {
		eachBelow(node, (below) => {
			if (below.status === "pending") below.status = "skipped";
		});
	} else if (event.status === "restored") {
		// A node restored whole never runs its descendants: they are restored with it, and shown like the
		// other restored nodes (duration 0).
		eachBelow(node, (below) => {
			if (below.status !== "pending") return;
			below.status = "restored";
			below.duration = 0;
			below.endedAt = event.at;
		});
	}
}

function onNodeEnd(run: RunState, event: Of<"node:end">): void {
	const node = nodeAt(run, event.path);
	node.status = event.status;
	node.duration = event.duration;
	node.endedAt = event.at;
	node.attempts = Math.max(node.attempts, event.attempt);
	if ("output" in event) node.output = event.output;
	if ("error" in event) node.error = event.error;
	settleBelow(node, event);
	const failed = event.status === "error" || event.status === "timeout";
	if (failed && run.failedAt === undefined) run.failedAt = event.path;
}

/** A compensated node: "undone" once its undo succeeded; a failed undo leaves it as it ended. */
function onNodeUndo(run: RunState, event: Of<"node:undo">): void {
	if (event.status !== "ok") return;
	const node = nodeAt(run, event.path);
	node.status = "undone";
	node.duration = event.duration;
	node.endedAt = event.at;
}

function onRunEnd(run: RunState, event: Of<"run:end">): void {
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
}

export function applyEvent(
	run: RunState,
	event: Exclude<PipeEvent, { type: "run:start" }>,
): void {
	switch (event.type) {
		case "node:start":
			onNodeStart(run, event);
			break;
		case "node:retry":
			onNodeRetry(run, event);
			break;
		case "node:items":
			onNodeItems(run, event);
			break;
		case "node:choice":
			onNodeChoice(run, event);
			break;
		case "node:end":
			onNodeEnd(run, event);
			break;
		case "node:undo":
			onNodeUndo(run, event);
			break;
		case "run:end":
			onRunEnd(run, event);
			break;
	}
}
