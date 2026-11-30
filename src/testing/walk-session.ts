/**
 * The machine behind walker(): drives one run through the gate hook of the executors, pauses before each
 * top-level stage (or an until() target), and records the trail. No public API of its own.
 * Layer: testing.
 */

import { prepare } from "../compose";
import type { CompiledNode, CompiledPipe } from "../domain/node";
import { execute } from "../exec/driver-async";
import { executeSync } from "../exec/driver-sync";
import type { PipeEvent, RunOptions, TrailEntry } from "../types";

type Fields = Record<string, unknown>;
type Gate = (node: CompiledNode, state: unknown) => void | Promise<void>;

/** The node the run is held before. */
export interface Pause {
	readonly path: string;
	readonly state: Fields;
	readonly release: () => void;
}

interface Recorded {
	readonly node: CompiledNode;
	readonly state: Fields;
	readonly root: Fields;
	readonly trail: number;
}

/** What a sync run ended with, captured instead of thrown. */
type Outcome =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly reason: unknown };

/** The view of a walk that walker() reads and steers. */
export interface WalkSession {
	/** Starts the run (once). */
	start(): void;
	/** Lets the paused node go on. */
	release(): void;
	/** Resolves when ready() is true, re-checked at every change of the run. */
	waitFor(ready: () => boolean): Promise<void>;
	/** Sets the until() target; undefined clears it. */
	target: string | undefined;
	/** The top-level stage the run is in (or last paused before). */
	readonly stage: string | undefined;
	readonly paused: Pause | undefined;
	readonly finished: boolean;
	readonly failed: boolean;
	readonly error: unknown;
	readonly output: unknown;
	/** Shallow copy of the top-level state. */
	snapshot(): Fields;
	/** Nodes ended so far (during a sync replay, only up to the current point). */
	trail(): TrailEntry[];
	/** True when the path is a top-level stage. */
	isRoot(path: string): boolean;
	/** The paths of the branches of a top-level parallel stage; undefined for any other path. */
	branchesOf(path: string): readonly string[] | undefined;
}

/** Records the node:end events as trail entries (with the choice of a strategy). */
function trailRecorder(): {
	trail: TrailEntry[];
	record: (event: PipeEvent) => void;
} {
	const trail: TrailEntry[] = [];
	const choices = new Map<string, string>();
	const record = (event: PipeEvent) => {
		if (event.type === "node:choice") choices.set(event.path, event.choice);
		else if (event.type === "node:end") {
			const entry: TrailEntry = {
				path: event.path,
				status: event.status,
				duration: event.duration,
				attempts: event.attempt,
			};
			const choice = choices.get(event.path);
			if (choice !== undefined) entry.choice = choice;
			trail.push(entry);
		}
	};
	return { trail, record };
}

function captureSync(run: () => unknown): Outcome {
	try {
		return { ok: true, value: run() };
	} catch (reason) {
		return { ok: false, reason };
	}
}

/** Creates the session of a walk over a compiled pipe. */
export function walkSession(
	compiled: CompiledPipe,
	input: unknown,
	opts: RunOptions<unknown>,
): WalkSession {
	const stages = compiled.root.stages;
	const roots = new Set(stages.map((stage) => stage.path));
	const groups = new Map<string, string[]>();
	for (const stage of stages) {
		if (stage.kind === "parallel")
			groups.set(
				stage.path,
				stage.stages.map((branch) => branch.path),
			);
	}
	const { trail, record } = trailRecorder();

	/** The live state of the top level (async), or the one recorded at the current point (sync replay). */
	let root: Fields = { input };
	let live: Fields | undefined;
	let trailShown: number | undefined;
	let started = false;
	let finished = false;
	let failed = false;
	let error: unknown;
	let output: unknown;
	let paused: Pause | undefined;
	let stage: string | undefined;
	const waiting: (() => void)[] = [];
	const notify = () => {
		for (const wake of waiting.splice(0)) wake();
	};

	const internal = prepare(compiled, opts);
	// prepare() (from the composition root) built the sink of the user observers.
	const inner = internal.sink;
	internal.sink = {
		emit(event, values, node) {
			record(event);
			inner?.emit(event, values, node);
		},
	};

	const session: WalkSession = {
		target: undefined,
		start() {
			if (started) return;
			started = true;
			if (compiled.mode === "sync") startSync();
			else startAsync();
		},
		release() {
			const pause = paused;
			paused = undefined;
			pause?.release();
		},
		async waitFor(ready) {
			while (!ready()) await new Promise<void>((wake) => waiting.push(wake));
		},
		get stage() {
			return stage;
		},
		get paused() {
			return paused;
		},
		get finished() {
			return finished;
		},
		get failed() {
			return failed;
		},
		get error() {
			return error;
		},
		get output() {
			return output;
		},
		snapshot: () => ({ ...root }),
		trail: () =>
			trailShown === undefined ? trail.slice() : trail.slice(0, trailShown),
		isRoot: (path) => roots.has(path),
		branchesOf: (path) => groups.get(path),
	};

	/** The gate of the walk: stops before each new top-level stage and before the until() target. */
	const gate: Gate = (node, state) => {
		const isRoot = roots.has(node.path);
		if (!(isRoot && node.path !== stage) && node.path !== session.target)
			return;
		if (isRoot) stage = node.path;
		return new Promise<void>((release) => {
			paused = { path: node.path, state: { ...(state as Fields) }, release };
			notify();
		});
	};

	const settle = () => {
		finished = true;
		if (live) root = live;
		trailShown = undefined;
		notify();
	};
	const succeed = (value: unknown) => {
		output = value;
		settle();
	};
	const fail = (reason: unknown) => {
		failed = true;
		error = reason;
		settle();
	};

	function startAsync() {
		internal.gate = (node, state) => {
			if (!live && roots.has(node.path)) {
				live = state as Fields;
				root = live;
			}
			return gate(node, state);
		};
		execute(compiled, input, opts, internal).then(succeed, fail);
	}

	/** Sync: the whole run now, recording every gate call; then a replay through the same gate. */
	function startSync() {
		const recorded: Recorded[] = [];
		internal.gate = (node, state) => {
			if (!live && roots.has(node.path)) live = state as Fields;
			recorded.push({
				node,
				state: { ...(state as Fields) },
				root: { ...(live ?? { input }) },
				trail: trail.length,
			});
		};
		const outcome = captureSync(() =>
			executeSync(compiled, input, opts, internal),
		);
		const final = live ? { ...live } : { input };
		live = undefined;
		const replay = async () => {
			for (const point of recorded) {
				root = point.root;
				trailShown = point.trail;
				await gate(point.node, point.state);
			}
			root = final;
		};
		replay().then(() =>
			outcome.ok ? succeed(outcome.value) : fail(outcome.reason),
		);
	}

	return session;
}
