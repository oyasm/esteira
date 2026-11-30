/**
 * The live hook of a run list: pages by cursor, filtered by pipe and status, and kept current by the
 * start and end events of any run (from the shared stream of the transport). Layer: dashboard
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "./live-hub";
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

type Runs = readonly RunRecord[];

const matches = (run: RunRecord, filters: RunFilters): boolean =>
	(filters.pipe === undefined || run.pipe === filters.pipe) &&
	(filters.status === undefined || run.status === filters.status);

/** Replaces the run when the list has it, or drops it when it no longer matches; never adds it. */
function updateRun(runs: Runs, run: RunRecord, filters: RunFilters): Runs {
	if (!matches(run, filters))
		return runs.filter((item) => item.runId !== run.runId);
	return runs.map((item) => (item.runId === run.runId ? run : item));
}

/** As updateRun, and appends a matching run the list does not have (for a list with every page loaded). */
function upsertRun(runs: Runs, run: RunRecord, filters: RunFilters): Runs {
	const known = runs.some((item) => item.runId === run.runId);
	if (known || !matches(run, filters)) return updateRun(runs, run, filters);
	return [...runs, run];
}

interface Pages {
	runs: Runs;
	setRuns(change: (runs: Runs) => Runs): void;
	cursor: string | undefined;
	loading: boolean;
	error: string | undefined;
	loadMore(): void;
}

/** The pages read so far for the filters; the first page is read again when they change. */
function usePages(
	transport: Transport,
	filters: RunFilters,
	limit: number,
): Pages {
	const { pipe, status } = filters;
	const [runs, setRuns] = useState<Runs>([]);
	const [cursor, setCursor] = useState<string>();
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string>();
	const read = useCallback(
		async (after: string | undefined, alive: () => boolean) => {
			setLoading(true);
			const query = { pipe, status, cursor: after, limit };
			const reply = await transport.request({ type: "list", query });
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
	const loadMore = () => void read(cursor, () => true);
	return { runs, setRuns, cursor, loading, error, loadMore };
}

/**
 * Keeps the pages current while runs start and end: each such event reads the run and updates its row (and
 * adds a new run when every page is loaded). The cursor is read through a ref, so "Load more" does not listen
 * again.
 */
function useRunChanges(
	transport: Transport,
	filters: RunFilters,
	pages: Pages,
) {
	const { pipe, status } = filters;
	const complete = useRef(true);
	complete.current = pages.cursor === undefined;
	const { setRuns } = pages;
	useEffect(() => {
		let live = true;
		const stop = listen(transport, (event) => {
			if (event.type !== "run:start" && event.type !== "run:end") return;
			if (pipe !== undefined && event.pipe !== pipe) return;
			void transport
				.request({ type: "get", runId: event.runId })
				.then((reply) => {
					if (!live || reply.type !== "run" || !reply.run) return;
					const run = reply.run;
					const merge = complete.current ? upsertRun : updateRun;
					setRuns((seen) => merge(seen, run, { pipe, status }));
				});
		});
		return () => {
			live = false;
			stop();
		};
	}, [transport, pipe, status, setRuns]);
}

/** Pages of runs for the filters, current while runs start and end. */
export function useRuns(
	transport: Transport,
	filters: RunFilters,
	limit = PAGE_SIZE,
): RunsState {
	const pages = usePages(transport, filters, limit);
	useRunChanges(transport, filters, pages);
	const { runs, cursor, loading, error, loadMore } = pages;
	return { runs, loading, hasMore: cursor !== undefined, error, loadMore };
}
