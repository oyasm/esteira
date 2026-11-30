/**
 * The live hooks of one run: its record (useRunRecord) and its record, events and tree (useRunView), kept
 * current by a subscription on the Transport. Layer: dashboard
 */
import type { PipeEvent } from "esteira";
import type { Description } from "esteira/observe";
import { applyEvent, createRunView, type RunView } from "esteira/observe";
import { useEffect, useMemo, useState } from "react";
import { replyError, startLivePull } from "./live-pull";
import type { RunEvent, RunRecord, Transport } from "./types";

/** What useRunRecord gives. */
export interface RunRecordState {
	/** The run as the store has it now; undefined until the first answer. */
	record: RunRecord | undefined;
	/** The message of the last failed request, cleared by the next good one. */
	error: string | undefined;
	/** Replaces the record, for an action that already holds the new one. */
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
	/** The message of the last failed request. */
	error: string | undefined;
}

async function readRecord(
	transport: Transport,
	runId: string,
): Promise<RunRecord | string> {
	const reply = await transport.request({ type: "get", runId });
	if (reply.type === "run") return reply.run ?? `run ${runId} not found`;
	return replyError(reply) ?? "unexpected reply";
}

/** The run record, current while the run emits events. */
export function useRunRecord(
	transport: Transport,
	runId: string,
): RunRecordState {
	const [record, setRecord] = useState<RunRecord>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		setRecord(undefined);
		setError(undefined);
		return startLivePull(transport, runId, async (alive) => {
			const got = await readRecord(transport, runId);
			if (!alive()) return;
			if (typeof got === "string") return setError(got);
			setError(undefined);
			setRecord(got);
		});
	}, [transport, runId]);
	return { record, error, setRecord };
}

/** A recorded event as the reducer takes it: a retry event always has its error there (absent: it was not captured). */
function pipeEventOf(event: RunEvent): PipeEvent {
	return event.type === "node:retry"
		? { ...event, error: event.error ?? null }
		: event;
}

/** The description of a pipe, asked once per pipe name. */
function useDescription(
	transport: Transport,
	pipe: string | undefined,
): Description | undefined {
	const [found, setFound] = useState<{
		pipe: string;
		description: Description;
	}>();
	useEffect(() => {
		if (pipe === undefined) return;
		let live = true;
		void transport.request({ type: "describe", pipe }).then((reply) => {
			if (live && reply.type === "description")
				setFound({ pipe, description: reply.description });
		});
		return () => {
			live = false;
		};
	}, [transport, pipe]);
	return found?.pipe === pipe ? found?.description : undefined;
}

/**
 * The record, the events and the live tree of a run. The tree is the description of the pipe (command
 * "describe") with every recorded event folded by applyEvent, so it equals what monitor() shows for the run.
 * Needs an EventStore in the engine: the history is what the tree is built from.
 */
export function useRunView(transport: Transport, runId: string): RunViewState {
	const { record, error } = useRunRecord(transport, runId);
	const [events, setEvents] = useState<readonly RunEvent[]>([]);
	const [historyError, setHistoryError] = useState<string>();
	const description = useDescription(transport, record?.pipe);
	useEffect(() => {
		setEvents([]);
		setHistoryError(undefined);
		let count = 0;
		return startLivePull(transport, runId, async (alive) => {
			const reply = await transport.request({
				type: "history",
				runId,
				after: count,
			});
			if (!alive()) return;
			if (reply.type !== "events") return setHistoryError(replyError(reply));
			count += reply.events.length;
			if (reply.events.length > 0)
				setEvents((seen) => [...seen, ...reply.events]);
		});
	}, [transport, runId]);
	const view = useMemo(
		() =>
			description &&
			events.reduce(
				(acc, event) => applyEvent(acc, pipeEventOf(event)),
				createRunView(description, runId),
			),
		[description, events, runId],
	);
	return { record, events, view, error: error ?? historyError };
}
