/**
 * The monitor: an observer that keeps, in memory, the state of the last runs it saw, built from events
 * alone. It answers which steps exist, which ran, where a run is, which case a strategy chose, how many
 * attempts a node took, and where it failed. renderTree and toMermaid read the RunView it returns.
 * Layer: observe.
 */
import type { PipeEvent } from "../types";
import { applyEvent } from "./apply-event";
import {
	currentOf,
	newRun,
	type RunState,
	summary,
	viewOf,
} from "./monitor-state";
import type {
	Monitor,
	MonitorOptions,
	RunSummary,
	RunView,
} from "./monitor-types";

export type {
	Monitor,
	MonitorNode,
	MonitorOptions,
	RunStatus,
	RunSummary,
	RunView,
} from "./monitor-types";

const DEFAULT_LIMIT = 100;

/** The run to drop to make room: the oldest finished one, else the oldest. */
function evictionCandidate(
	runs: ReadonlyMap<string, RunState>,
): string | undefined {
	for (const [id, run] of runs) if (run.status !== "running") return id;
	return runs.keys().next().value;
}

function checkLimit(limit: number): void {
	if (!(Number.isInteger(limit) && limit >= 1)) {
		throw new RangeError("monitor: limit must be an integer >= 1");
	}
}

/**
 * A monitor: an observer that keeps the state of the last runs in memory (100 by default; the oldest
 * finished run is evicted first). Give it in `observers` and ask it get(runId), runs(), current(runId).
 * The tree comes from the description that run:start carries (or from options.pipes); captured values
 * are kept by reference, not cloned.
 * @example
 * const watch = monitor();
 * await checkout.run(input, { observers: [watch], runId: "r1" });
 * watch.current("r1"); // [] once finished; the deepest running paths while it runs
 * console.log(renderTree(checkout.describe(), watch.get("r1")));
 */
export function monitor(options: MonitorOptions = {}): Monitor {
	const limit = options.limit ?? DEFAULT_LIMIT;
	checkLimit(limit);
	const pipes = options.pipes ?? [];
	const runs = new Map<string, RunState>();
	const listeners = new Set<(event: PipeEvent) => void>();

	const start = (event: Extract<PipeEvent, { type: "run:start" }>) => {
		const old = runs.get(event.runId);
		if (old && old.status === "running" && old.pipe !== event.pipe) return; // a nested pipe
		if (old) runs.delete(event.runId);
		if (runs.size >= limit) {
			const evict = evictionCandidate(runs);
			if (evict !== undefined) runs.delete(evict);
		}
		const description =
			event.description ?? pipes.find((p) => p.name === event.pipe)?.describe();
		runs.set(event.runId, newRun(event, description));
	};

	const apply = (event: PipeEvent) => {
		if (event.type === "run:start") return start(event);
		const run = runs.get(event.runId);
		if (run) applyEvent(run, event);
	};

	const observer = (event: PipeEvent): void => {
		try {
			apply(event);
		} catch {
			// A malformed event never breaks the run that emitted it.
		}
		for (const listener of [...listeners]) {
			try {
				listener(event);
			} catch {
				// A listener never breaks the monitor nor the run.
			}
		}
	};

	return Object.assign(observer, {
		runs: (): RunSummary[] => [...runs.values()].map(summary),
		get(runId: string): RunView | undefined {
			const run = runs.get(runId);
			return run ? viewOf(run) : undefined;
		},
		current(runId: string): string[] | undefined {
			const run = runs.get(runId);
			return run ? currentOf(run) : undefined;
		},
		subscribe(listener: (event: PipeEvent) => void): () => void {
			const own = (event: PipeEvent) => listener(event);
			listeners.add(own);
			return () => {
				listeners.delete(own);
			};
		},
	});
}
