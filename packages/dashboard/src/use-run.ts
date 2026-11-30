/**
 * The live hooks of one run: its record (useRunRecord) and its record, events and tree (useRunView). Both read
 * the shared feed of the run (run-feed.ts), so any number of components on one run make one live pull over
 * the one stream of the transport. Layer: dashboard
 */
import type { RunView } from "@esteira/core/observe";
import { useCallback, useSyncExternalStore } from "react";
import {
	followRun,
	type RunFeedState,
	runState,
	setRunRecord,
} from "./run-feed";
import type { RunEvent, RunRecord, Transport } from "./types";

/** What useRunRecord gives. */
export interface RunRecordState {
	/** The run as the store has it now; undefined until the first answer. */
	record: RunRecord | undefined;
	/** The message of the last failed request, cleared by the next good one. */
	error: string | undefined;
	/** Replaces the record (for every component on the run), for an action that already holds the new one. */
	setRecord(record: RunRecord): void;
}

/** What useRunView gives: the record, the events, the tree they fold into and the timeline source. */
export interface RunViewState {
	/** The run as the store has it now. */
	record: RunRecord | undefined;
	/** The recorded events of the run, in order. */
	events: readonly RunEvent[];
	/** The tree of the pipe with the state of the run; undefined until the description arrives. */
	view: RunView | undefined;
	/**
	 * True when the history is empty (the engine has no EventStore) and the run has stopped: the tree then
	 * comes from the trail of the last snapshot of the record.
	 */
	fromSnapshot: boolean;
	/** The message of the last failed request. */
	error: string | undefined;
}

/** The shared state of the run, current while the run emits events. */
function useRunFeed(transport: Transport, runId: string): RunFeedState {
	const follow = useCallback(
		(changed: () => void) => followRun(transport, runId, changed),
		[transport, runId],
	);
	const read = () => runState(transport, runId);
	return useSyncExternalStore(follow, read, read);
}

/** The run record, current while the run emits events. */
export function useRunRecord(
	transport: Transport,
	runId: string,
): RunRecordState {
	const { record, error } = useRunFeed(transport, runId);
	const setRecord = useCallback(
		(next: RunRecord) => setRunRecord(transport, runId, next),
		[transport, runId],
	);
	return { record, error, setRecord };
}

/**
 * The record, the events and the live tree of a run. The tree is the description of the pipe (command
 * "describe") with the recorded events folded by applyEvent, so it equals what monitor() shows for the run;
 * each new event is folded onto the last tree. Without an EventStore in the engine the history is empty, and
 * the tree of a stopped run comes from the trail of its snapshot (fromSnapshot).
 */
export function useRunView(transport: Transport, runId: string): RunViewState {
	const { record, events, view, fromSnapshot, error } = useRunFeed(
		transport,
		runId,
	);
	return { record, events, view, fromSnapshot, error };
}
