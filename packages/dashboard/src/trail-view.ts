/**
 * The tree of a run without events: when the engine has no EventStore the history is empty, so the view of a
 * stopped run is drawn from the trail of its last snapshot (status, attempts, duration and chosen case of each
 * finished node) and its waits. Pure. Layer: dashboard
 */
import type { Description, RunView } from "@esteira/core/observe";
import { createRunView } from "@esteira/core/observe";
import type { RunRecord, RunStatus } from "./types";

type NodeView = RunView["root"];
type TrailEntry = NonNullable<RunRecord["snapshot"]>["trail"][number];

/** The status of the view (and of its root node) for each status of a stopped record. */
const VIEW_STATUS: Record<RunStatus, RunView["status"]> = {
	running: "running",
	ok: "ok",
	error: "error",
	suspended: "suspended",
	cancelled: "aborted",
};

interface Known {
	trail: ReadonlyMap<string, TrailEntry>;
	waits: ReadonlySet<string>;
}

function withTrail(node: NodeView, known: Known): NodeView {
	const children = node.children.map((child) => withTrail(child, known));
	if (known.waits.has(node.path))
		return { ...node, status: "suspended", children };
	const entry = known.trail.get(node.path);
	if (!entry) return { ...node, children };
	const { status, attempts, duration, choice } = entry;
	const chosen = choice === undefined ? {} : { choice };
	return { ...node, status, attempts, duration, ...chosen, children };
}

/** The view of a stopped run as its record has it: the trail of its snapshot over the pending tree. */
export function trailView(
	description: Description,
	record: RunRecord,
): RunView {
	const base = createRunView(description, record.runId);
	const trail = new Map(
		(record.snapshot?.trail ?? []).map((entry) => [entry.path, entry]),
	);
	const known = {
		trail,
		waits: new Set(record.waits.map((wait) => wait.path)),
	};
	const status = VIEW_STATUS[record.status];
	const root = withTrail(base.root, known);
	return { ...base, status, root: { ...root, status }, current: [] };
}

/** True when the tree of the record must come from its snapshot: no events, and the run is not running. */
export function needsTrail(
	record: RunRecord | undefined,
	events: readonly unknown[],
): boolean {
	return (
		record !== undefined && record.status !== "running" && events.length === 0
	);
}
