/**
 * The live hook of a run list: pages by cursor, filtered by pipe and status, and kept current by the
 * start and end events of any run. Layer: dashboard
 */
import { useCallback, useEffect, useState } from "react";
import { replyError } from "./live-pull";
import type { RunRecord, RunStatus, Transport } from "./types";

/** The filters of a run list; absent means all. */
export interface RunFilters {
	/** Only runs of this pipe. */
	pipe?: string;
	/** Only runs with this status. */
	status?: RunStatus;
}

/** What useRuns gives. */
export interface RunsState {
	/** The runs loaded so far, in the order the store gives them (creation order). */
	runs: readonly RunRecord[];
	/** True while a page is being read. */
	loading: boolean;
	/** True when the store has a next page. */
	hasMore: boolean;
	/** The message of the last failed request. */
	error: string | undefined;
	/** Reads the next page. */
	loadMore(): void;
}

const PAGE_SIZE = 25;

const matches = (run: RunRecord, filters: RunFilters): boolean =>
	(filters.pipe === undefined || run.pipe === filters.pipe) &&
	(filters.status === undefined || run.status === filters.status);

/** Replaces the run, drops it when it no longer matches, or appends it when the list is complete. */
function upsert(
	runs: readonly RunRecord[],
	run: RunRecord,
	filters: RunFilters,
	complete: boolean,
): readonly RunRecord[] {
	const known = runs.some((item) => item.runId === run.runId);
	if (!matches(run, filters))
		return runs.filter((item) => item.runId !== run.runId);
	if (known) return runs.map((item) => (item.runId === run.runId ? run : item));
	return complete ? [...runs, run] : runs;
}

/** Pages of runs for the filters, current while runs start and end. */
export function useRuns(
	transport: Transport,
	filters: RunFilters,
	limit = PAGE_SIZE,
): RunsState {
	const { pipe, status } = filters;
	const [runs, setRuns] = useState<readonly RunRecord[]>([]);
	const [cursor, setCursor] = useState<string>();
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string>();
	const read = useCallback(
		async (after: string | undefined, alive: () => boolean) => {
			setLoading(true);
			const reply = await transport.request({
				type: "list",
				query: { pipe, status, cursor: after, limit },
			});
			if (!alive()) return;
			setLoading(false);
			if (reply.type !== "runs") return setError(replyError(reply));
			setError(undefined);
			setCursor(reply.cursor);
			setRuns((seen) =>
				after === undefined ? reply.runs : [...seen, ...reply.runs],
			);
		},
		[transport, pipe, status, limit],
	);
	useEffect(() => {
		let live = true;
		void read(undefined, () => live);
		return () => {
			live = false;
		};
	}, [read]);
	useEffect(() => {
		let live = true;
		const stop = transport.subscribe({ pipe }, (event) => {
			if (event.type !== "run:start" && event.type !== "run:end") return;
			void transport
				.request({ type: "get", runId: event.runId })
				.then((reply) => {
					if (!live || reply.type !== "run" || !reply.run) return;
					const run = reply.run;
					setRuns((seen) =>
						upsert(seen, run, { pipe, status }, cursor === undefined),
					);
				});
		});
		return () => {
			live = false;
			stop();
		};
	}, [transport, pipe, status, cursor]);
	const loadMore = () => void read(cursor, () => true);
	return { runs, loading, hasMore: cursor !== undefined, error, loadMore };
}
