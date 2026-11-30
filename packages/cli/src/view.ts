/**
 * The tree of a stopped run drawn from a snapshot, without events: the trail gives status, attempts,
 * duration and chosen case of every finished node, snapshot.suspended the waits. Map items are not drawn
 * (the trail has them, the description does not). Pure. Layer: cli
 */
import {
	createRunView,
	type Description,
	type MonitorNode,
	type RunView,
} from "@esteira/core/observe";

import type { SnapshotData } from "./load";

type Trail = SnapshotData["trail"][number];

function withTrail(
	node: MonitorNode,
	trail: ReadonlyMap<string, Trail>,
	waits: ReadonlySet<string>,
): MonitorNode {
	const children = node.children.map((child) => withTrail(child, trail, waits));
	if (waits.has(node.path)) return { ...node, status: "suspended", children };
	const entry = trail.get(node.path);
	if (!entry) return { ...node, children };
	const { status, attempts, duration, choice } = entry;
	return {
		...node,
		status,
		attempts,
		duration,
		...(choice === undefined ? {} : { choice }),
		children,
	};
}

/** How the snapshot left the run: finished, suspended at waits, or stopped at a stage. */
export function snapshotStatus(snapshot: SnapshotData): RunView["status"] {
	if (snapshot.suspended && Object.keys(snapshot.suspended).length > 0)
		return "suspended";
	if (snapshot.at === null) return "ok";
	return snapshot.trail.some(
		(e) => e.status === "error" || e.status === "timeout",
	)
		? "error"
		: "aborted";
}

/** The view of the run as the snapshot has it, over the description of its pipe. */
export function snapshotView(
	description: Description,
	snapshot: SnapshotData,
): RunView {
	const base = createRunView(description, snapshot.runId);
	const trail = new Map(snapshot.trail.map((entry) => [entry.path, entry]));
	const waits = new Set(Object.keys(snapshot.suspended ?? {}));
	const status = snapshotStatus(snapshot);
	const root = withTrail(base.root, trail, waits);
	return { ...base, status, root: { ...root, status }, current: [] };
}
