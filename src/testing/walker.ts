/**
 * walker(pipe, input): runs a pipe one top-level stage at a time, or up to a given path, and shows the
 * state and the trail in between. Built on the gate hook of the executors and a sink of its own.
 */

import { prepare } from "../compose";
import { compiledOf } from "../declare/pipe";
import type { CompiledNode } from "../domain/node";
import { execute } from "../exec/driver-async";
import { executeSync } from "../exec/driver-sync";
import type { Sink } from "../exec/hooks";
import type {
	AnyPipe,
	PathsOf,
	PipeEvent,
	RunOptions,
	StateOf,
	TrailEntry,
} from "../types";

type InputOf<P extends AnyPipe> = Parameters<P["run"]>[0];
type OutputOf<P extends AnyPipe> = Awaited<ReturnType<P["run"]>>;

/** The state while walking: input, and the steps that already ran (the others are undefined). */
export type WalkState<P> = Readonly<
	Pick<StateOf<P>, "input" & keyof StateOf<P>> &
		Partial<Omit<StateOf<P>, "input">>
>;

/** What next() returns: the top-level stage that just ran. */
export interface WalkStep<P> {
	/** Path of the top-level stage; for a parallel stage, the group path "(a+b)". */
	readonly path: string;
	/** Output of the stage; for a parallel stage, a record { branch: output }; for the last one, the pipe output. */
	readonly output: unknown;
	/** Shallow copy of the accumulated state after the stage. */
	readonly state: WalkState<P>;
	/** True when the run finished with this stage. */
	readonly done: boolean;
}

/** What until() returns: the node the walker stopped before. */
export interface WalkPause {
	/** Path of the node about to start. */
	readonly path: string;
	/** Shallow copy of the state the node is about to receive (in a nested pipe, the nested state). */
	readonly state: unknown;
}

/** Runs a pipe step by step: walker(pipe, input). */
export interface Walker<P extends AnyPipe> {
	/** Runs the next top-level stage. Rejects with the original error if the run fails. */
	next(): Promise<WalkStep<P>>;
	/** Runs until the node at path is about to start (any level), and stops there. */
	until(path: PathsOf<P>): Promise<WalkPause>;
	/** The state so far: input, and the top-level steps that already ran. */
	readonly state: WalkState<P>;
	/** Nodes already ended, in order. */
	readonly trail: readonly TrailEntry[];
	/** True once the run finished (or failed). */
	readonly done: boolean;
	/** The error the run failed with; undefined while it did not fail. */
	readonly error: unknown;
	/** The pipe output once the run finished. */
	readonly output: OutputOf<P> | undefined;
}

interface Pause {
	readonly path: string;
	readonly state: Record<string, unknown>;
	readonly release: () => void;
}

interface Recorded {
	readonly node: CompiledNode;
	readonly state: Record<string, unknown>;
	readonly root: Record<string, unknown>;
	readonly trail: number;
}

/**
 * A walker over a run of pipe. The run starts at the first next() or until(); await each call before the
 * next one (calls are queued anyway). Observers, capture, replace, clock and the other run options pass
 * through to the executor.
 *
 * A sync pipe cannot stop in the middle of a run: on the first call the whole run happens at once (every
 * side effect and every event), and next() and until() then replay what was recorded, with the same API.
 */
export function walker<P extends AnyPipe>(
	pipe: P,
	input: InputOf<P>,
	options?: RunOptions<P>,
): Walker<P> {
	const compiled = compiledOf(pipe);
	const opts = (options ?? {}) as RunOptions<unknown>;
	const stages = compiled.root.stages ?? [];
	const roots = new Set(stages.map((stage) => stage.path));
	const groups = new Map<string, string[]>();
	for (const stage of stages) {
		if (stage.kind === "parallel")
			groups.set(
				stage.path,
				(stage.stages ?? []).map((branch) => branch.path),
			);
	}

	const trail: TrailEntry[] = [];
	const choices = new Map<string, string>();
	/** The live state of the top level (async), or the one recorded at the current point (sync replay). */
	let root: Record<string, unknown> = { input };
	let live: Record<string, unknown> | undefined;
	let trailShown: number | undefined;

	let started = false;
	let finished = false;
	let failed = false;
	let error: unknown;
	let output: unknown;
	let paused: Pause | undefined;
	let stage: string | undefined;
	let target: string | undefined;
	const waiting: (() => void)[] = [];
	const notify = () => {
		for (const wake of waiting.splice(0)) wake();
	};
	const waitFor = async (ready: () => boolean) => {
		while (!ready()) await new Promise<void>((wake) => waiting.push(wake));
	};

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

	const internal = prepare(compiled, opts);
	// prepare() (from the composition root) built the sink of the user observers.
	const inner: Sink | undefined = internal.sink;
	internal.sink = {
		emit(event, values, node) {
			record(event);
			inner?.emit(event, values, node);
		},
	};

	/** The gate of the walk: stops before each new top-level stage and before the until() target. */
	const gate = (node: CompiledNode, state: unknown): void | Promise<void> => {
		const isRoot = roots.has(node.path);
		if (!(isRoot && node.path !== stage) && node.path !== target) return;
		if (isRoot) stage = node.path;
		return new Promise<void>((release) => {
			paused = {
				path: node.path,
				state: { ...(state as Record<string, unknown>) },
				release,
			};
			notify();
		});
	};

	const finish = (ok: boolean, value: unknown) => {
		finished = true;
		if (ok) output = value;
		else {
			failed = true;
			error = value;
		}
		if (live) root = live;
		trailShown = undefined;
		notify();
	};

	const startAsync = () => {
		internal.gate = (node, state) => {
			if (!live && roots.has(node.path)) {
				live = state as Record<string, unknown>;
				root = live;
			}
			return gate(node, state);
		};
		execute(compiled, input, opts, internal).then(
			(value) => finish(true, value),
			(reason) => finish(false, reason),
		);
	};

	/** Sync: the whole run now, recording every gate call; then a replay through the same gate. */
	const startSync = () => {
		const recorded: Recorded[] = [];
		internal.gate = (node, state) => {
			if (!live && roots.has(node.path))
				live = state as Record<string, unknown>;
			recorded.push({
				node,
				state: { ...(state as Record<string, unknown>) },
				root: { ...(live ?? { input }) },
				trail: trail.length,
			});
		};
		let ok = true;
		let value: unknown;
		try {
			value = executeSync(compiled, input, opts, internal);
		} catch (reason) {
			ok = false;
			value = reason;
		}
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
		replay().then(() => finish(ok, value));
	};

	const start = () => {
		if (started) return;
		started = true;
		if (compiled.mode === "sync") startSync();
		else startAsync();
	};

	const release = () => {
		const pause = paused;
		paused = undefined;
		pause?.release();
	};

	const fail = (): never => {
		throw error;
	};

	let queue: Promise<unknown> = Promise.resolve();
	const serial = <T>(run: () => Promise<T>): Promise<T> => {
		const result = queue.then(run);
		queue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};

	const snapshotOf = () => ({ ...root }) as WalkState<P>;

	const outputOf = (path: string, state: Record<string, unknown>) => {
		const branches = groups.get(path);
		if (!branches) return state[path];
		const out: Record<string, unknown> = {};
		for (const branch of branches) out[branch] = state[branch];
		return out;
	};

	return {
		next() {
			return serial(async () => {
				if (finished) throw new Error("walker: run already finished");
				target = undefined;
				start();
				await waitFor(() => paused !== undefined || finished);
				if (finished) return failed ? fail() : step(undefined);
				const ran = stage;
				release();
				await waitFor(
					() => (paused !== undefined && roots.has(paused.path)) || finished,
				);
				if (finished && failed) return fail();
				return step(ran);
			});
		},
		until(path) {
			return serial(async () => {
				const wanted = path as string;
				if (!compiled.byPath.has(wanted) || wanted === "") {
					throw new TypeError(`walker.until: unknown path "${wanted}"`);
				}
				start();
				for (;;) {
					await waitFor(() => paused !== undefined || finished);
					if (paused && paused.path === wanted) {
						target = undefined;
						return { path: wanted, state: { ...paused.state } };
					}
					if (finished) {
						if (failed) return fail();
						throw new Error(`walker.until: "${wanted}" was not reached`);
					}
					target = wanted;
					release();
				}
			});
		},
		get state() {
			return snapshotOf();
		},
		get trail() {
			return trailShown === undefined
				? trail.slice()
				: trail.slice(0, trailShown);
		},
		get done() {
			return finished;
		},
		get error() {
			return error;
		},
		get output() {
			return output as OutputOf<P> | undefined;
		},
	};

	function step(ran: string | undefined): WalkStep<P> {
		const path = ran ?? "";
		const state = snapshotOf();
		return {
			path,
			output: outputOf(path, state as Record<string, unknown>),
			state,
			done: finished,
		};
	}
}
