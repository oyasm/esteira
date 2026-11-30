/**
 * RunList: the runs of an engine with filters by pipe and status and paging by cursor, over a Transport.
 * Layer: dashboard
 */
import { useState } from "react";
import { timeLabel } from "./format";
import {
	RUN_STATUSES,
	type RunRecord,
	type RunStatus,
	type Transport,
} from "./types";
import { type RunFilters, useRuns } from "./use-runs";

/** Props of RunList. */
export interface RunListProps {
	/** Where the runs come from: httpTransport, or an adapter over engine.handle and engine.subscribe. */
	transport: Transport;
	/** Initial filters; the user changes them in the toolbar. */
	filters?: RunFilters;
	/** Runs per page (default 25). */
	pageSize?: number;
	/** Called with the id of the run whose row is clicked. */
	onSelect?(runId: string): void;
}

const isStatus = (value: string): value is RunStatus =>
	RUN_STATUSES.some((status) => status === value);

interface FilterBarProps {
	pipe: string;
	status: RunStatus | undefined;
	onPipe(pipe: string): void;
	onStatus(status: RunStatus | undefined): void;
}

/** The pipe filter and the status filter. */
function FilterBar({ pipe, status, onPipe, onStatus }: FilterBarProps) {
	return (
		<div className="ed-toolbar">
			<label>
				Pipe <input value={pipe} onChange={(e) => onPipe(e.target.value)} />
			</label>
			<label>
				Status{" "}
				<select
					value={status ?? ""}
					onChange={(e) =>
						onStatus(isStatus(e.target.value) ? e.target.value : undefined)
					}
				>
					<option value="">all</option>
					{RUN_STATUSES.map((item) => (
						<option key={item} value={item}>
							{item}
						</option>
					))}
				</select>
			</label>
		</div>
	);
}

/** One row per run; a click selects it. */
function RunTable({
	runs,
	onSelect,
}: Pick<RunListProps, "onSelect"> & { runs: readonly RunRecord[] }) {
	return (
		<table>
			<thead>
				<tr>
					<th>Run</th>
					<th>Pipe</th>
					<th>Status</th>
					<th>Updated</th>
				</tr>
			</thead>
			<tbody>
				{runs.map((run) => (
					<tr
						key={run.runId}
						data-selectable=""
						onClick={() => onSelect?.(run.runId)}
					>
						<td>{run.runId}</td>
						<td>{run.pipe}</td>
						<td>
							<span className="ed-badge" data-status={run.status}>
								{run.status}
							</span>
						</td>
						<td className="ed-muted">{timeLabel(run.updatedAt)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

/**
 * A table of runs, current while runs start and end, with a pipe filter, a status filter and a "Load more"
 * button while the store has another page.
 * @example
 * <RunList transport={httpTransport("/api")} onSelect={setRunId} />
 */
export function RunList({
	transport,
	filters,
	pageSize,
	onSelect,
}: RunListProps) {
	const [pipe, setPipe] = useState(filters?.pipe ?? "");
	const [status, setStatus] = useState<RunStatus | undefined>(filters?.status);
	const state = useRuns(
		transport,
		{ pipe: pipe || undefined, status },
		pageSize,
	);
	return (
		<section className="esteira-dash" aria-label="Runs">
			<FilterBar
				pipe={pipe}
				status={status}
				onPipe={setPipe}
				onStatus={setStatus}
			/>
			{state.error && (
				<p className="ed-error" role="alert">
					{state.error}
				</p>
			)}
			<RunTable runs={state.runs} onSelect={onSelect} />
			{!state.loading && state.runs.length === 0 && (
				<p className="ed-muted">No runs.</p>
			)}
			{state.hasMore && (
				<button type="button" onClick={state.loadMore} disabled={state.loading}>
					Load more
				</button>
			)}
		</section>
	);
}
