/**
 * The public types of the monitor: the run and node views it returns and its options. Layer: observe.
 */
import type { Description } from "../domain/node";
import type { Mode, NodeKind, NodeStatus, Observer, PipeEvent } from "../types";

/** The status of a run in a monitor; "suspended": it stopped at a wait without its signal. */
export type RunStatus = "running" | "ok" | "error" | "aborted" | "suspended";

/** A node of a run as the monitor sees it: the static tree, filled in from the events. */
export interface MonitorNode {
	/** Full path of the node ("" for the root). */
	readonly path: string;
	/** The node's key; for the root, the pipe name. */
	readonly name: string;
	/** Kind of the outer node of a fused chain (a `when` and its target share one node). */
	readonly kind: NodeKind;
	/** Mode of the pipe the node belongs to. */
	readonly mode: Mode;
	/** "pending" until it starts, then running and how it ended. */
	readonly status: NodeStatus;
	/** 0 while pending; the highest attempt seen. */
	readonly attempts: number;
	/** Strategy: the chosen case key. */
	readonly choice?: string;
	/** Strategy: the declared cases. */
	readonly cases?: readonly string[];
	/** Map: how many items its list has, once known (node:items); its items are its children "~0", "~1", ... */
	readonly items?: number;
	/** `at` of the last node:start. */
	readonly startedAt?: number;
	/** `at` of its node:end. */
	readonly endedAt?: number;
	/** From node:end. */
	readonly duration?: number;
	/** Present (`"input" in node`) only when the run captured it. */
	readonly input?: unknown;
	/** Present (`"output" in node`) only when the run captured it. */
	readonly output?: unknown;
	/** The error the node ended with. */
	readonly error?: unknown;
	/** Nodes below this one, in order. */
	readonly children: readonly MonitorNode[];
}

/** A run kept by a monitor, without its tree. */
export interface RunSummary {
	/** Id of the run. */
	readonly runId: string;
	/** Name of the pipe. */
	readonly pipe: string;
	/** "async" or "sync". */
	readonly mode: Mode;
	/** "running" until run:end, then how it ended. */
	readonly status: RunStatus;
	/** True when the run resumed from a snapshot. */
	readonly resumed: boolean;
	/** `at` of run:start. */
	readonly startedAt: number;
	/** `at` of run:end. */
	readonly endedAt?: number;
	/** From run:end. */
	readonly duration?: number;
}

/** A run kept by a monitor, with its tree: monitor.get(runId); renderTree and toMermaid draw it. */
export interface RunView extends RunSummary {
	/** Path ""; its status mirrors the run's. */
	readonly root: MonitorNode;
	/** From run:end. */
	readonly error?: unknown;
	/** Path of the first node:end with status error or timeout (the deepest one). */
	readonly failedAt?: string;
	/** The deepest running paths, in start order; the same as current(runId). */
	readonly current: readonly string[];
}

/** Options of monitor(). */
export interface MonitorOptions {
	/** How many runs to keep. Default 100. An integer >= 1, otherwise RangeError. */
	readonly limit?: number;
	/** Pipes whose description is used when a run:start carries none. Matched by name. */
	readonly pipes?: readonly {
		readonly name: string;
		describe(): Description;
	}[];
}

/** An observer that keeps the last runs in memory; give it in `observers` and query it. */
export interface Monitor extends Observer {
	(event: PipeEvent): void;
	/** Summaries of the kept runs, oldest first. */
	runs(): RunSummary[];
	/** A copy of the run's tree; undefined when unknown or already evicted. */
	get(runId: string): RunView | undefined;
	/** Paths of the deepest running nodes, in start order. [] when finished; undefined when unknown. */
	current(runId: string): string[] | undefined;
	/** Called after the event was applied. Returns the function that cancels the subscription. */
	subscribe(listener: (event: PipeEvent) => void): () => void;
}
