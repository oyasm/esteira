/**
 * The shared live state of one run: its record, its events, the description of its pipe and the tree they
 * fold into, read by one live pull (get, then history after the events already held, then describe once) for
 * every component that shows the run. Components read it with useSyncExternalStore (use-run.ts); the feed
 * starts with the first reader and stops with the last. Layer: dashboard
 */
import type { PipeEvent } from "@esteira/core";
import type { Description, RunView } from "@esteira/core/observe";
import { applyEvent, createRunView } from "@esteira/core/observe";
import { replyError, startLivePull } from "./live-pull";
import { needsTrail, trailView } from "./trail-view";
import type { RunEvent, RunRecord, Transport } from "./types";

/** What every reader of a run sees. */
export interface RunFeedState {
	/** The run as the store has it now; undefined until the first answer. */
	readonly record: RunRecord | undefined;
	/** The recorded events of the run, in order. */
	readonly events: readonly RunEvent[];
	/** The tree of the run; undefined until the description arrives. */
	readonly view: RunView | undefined;
	/** True when the tree comes from the snapshot of the record because the history is empty (no EventStore). */
	readonly fromSnapshot: boolean;
	/** The message of the last failed request (record, history or description). */
	readonly error: string | undefined;
}

interface Feed {
	state: RunFeedState;
	readers: Set<() => void>;
	description?: Description;
	/** The view of the events folded so far, and how many. */
	folded?: { view: RunView; count: number };
	errors: { record?: string; history?: string; description?: string };
	stop?: () => void;
}

/** The state before any answer. */
export const EMPTY_RUN: RunFeedState = {
	record: undefined,
	events: [],
	view: undefined,
	fromSnapshot: false,
	error: undefined,
};

const feeds = new WeakMap<Transport, Map<string, Feed>>();

function feedsOf(transport: Transport): Map<string, Feed> {
	const found = feeds.get(transport);
	if (found) return found;
	const created = new Map<string, Feed>();
	feeds.set(transport, created);
	return created;
}

/** A recorded event as the reducer takes it: a retry event always has its error there (absent: not captured). */
function pipeEventOf(event: RunEvent): PipeEvent {
	return event.type === "node:retry"
		? { ...event, error: event.error ?? null }
		: event;
}

/** Folds only the events that came after the last fold onto the last view. */
function foldNew(feed: Feed, description: Description, runId: string): RunView {
	const start = feed.folded ?? {
		view: createRunView(description, runId),
		count: 0,
	};
	const { events } = feed.state;
	const view = events
		.slice(start.count)
		.reduce((acc, event) => applyEvent(acc, pipeEventOf(event)), start.view);
	feed.folded = { view, count: events.length };
	return view;
}

/** Sets the record and the events, recomputes the tree and tells the readers. */
function publish(
	feed: Feed,
	runId: string,
	change: Partial<Pick<RunFeedState, "record" | "events">>,
): void {
	const { record, events } = { ...feed.state, ...change };
	feed.state = { ...feed.state, record, events };
	const { description } = feed;
	const fromSnapshot = needsTrail(record, events);
	let view: RunView | undefined;
	if (description && record && fromSnapshot)
		view = trailView(description, record);
	else if (description) view = foldNew(feed, description, runId);
	const { errors } = feed;
	const error = errors.record ?? errors.history ?? errors.description;
	feed.state = { ...feed.state, view, fromSnapshot, error };
	for (const reader of [...feed.readers]) reader();
}

async function readRecord(feed: Feed, transport: Transport, runId: string) {
	const reply = await transport.request({ type: "get", runId });
	if (reply.type === "run" && reply.run) {
		feed.errors.record = undefined;
		return reply.run;
	}
	feed.errors.record =
		reply.type === "run"
			? `run ${runId} not found`
			: (replyError(reply) ?? "unexpected reply");
	return feed.state.record;
}

async function readNewEvents(feed: Feed, transport: Transport, runId: string) {
	const { events } = feed.state;
	const reply = await transport.request({
		type: "history",
		runId,
		after: events.length,
	});
	if (reply.type !== "events") {
		feed.errors.history = replyError(reply) ?? "unexpected reply";
		return events;
	}
	feed.errors.history = undefined;
	return reply.events.length > 0 ? [...events, ...reply.events] : events;
}

/** Asks the description of the pipe once (again after a failure). */
async function readDescription(feed: Feed, transport: Transport, pipe: string) {
	if (feed.description) return;
	const reply = await transport.request({ type: "describe", pipe });
	if (reply.type === "description") {
		feed.description = reply.description;
		feed.errors.description = undefined;
		return;
	}
	feed.errors.description = replyError(reply) ?? "unexpected reply";
}

function start(feed: Feed, transport: Transport, runId: string): () => void {
	return startLivePull(transport, runId, async (alive) => {
		const [events, record] = await Promise.all([
			readNewEvents(feed, transport, runId),
			readRecord(feed, transport, runId),
		]);
		if (record) await readDescription(feed, transport, record.pipe);
		if (alive()) publish(feed, runId, { record, events });
	});
}

/** The state of the run now (EMPTY_RUN when nobody follows it). */
export function runState(transport: Transport, runId: string): RunFeedState {
	return feedsOf(transport).get(runId)?.state ?? EMPTY_RUN;
}

/**
 * Follows the run: reader is called after every change of its state. The first reader starts the live pull,
 * the last one to leave stops it and drops the state. Returns the function that stops following.
 */
export function followRun(
	transport: Transport,
	runId: string,
	reader: () => void,
): () => void {
	const all = feedsOf(transport);
	let feed = all.get(runId);
	if (!feed) {
		feed = { state: EMPTY_RUN, readers: new Set(), errors: {} };
		all.set(runId, feed);
	}
	const followed = feed;
	followed.readers.add(reader);
	followed.stop ??= start(followed, transport, runId);
	return () => {
		followed.readers.delete(reader);
		if (followed.readers.size > 0) return;
		followed.stop?.();
		if (all.get(runId) === followed) all.delete(runId);
	};
}

/** Replaces the record of a followed run, for an action that already holds the new one. */
export function setRunRecord(
	transport: Transport,
	runId: string,
	record: RunRecord,
): void {
	const feed = feedsOf(transport).get(runId);
	if (feed) publish(feed, runId, { record });
}
