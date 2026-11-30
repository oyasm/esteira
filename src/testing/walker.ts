/**
 * walker(pipe, input): runs a pipe one top-level stage at a time, or up to a given path, and shows the
 * state and the trail in between. Built on the gate hook of the executors and a sink of its own.
 * Layer: testing.
 */

import { compiledOf } from "../declare/pipe";
import type {
	AnyPipe,
	PathsOf,
	RunOptions,
	StateOf,
	TrailEntry,
} from "../types";
import { walkSession } from "./walk-session";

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
	const session = walkSession(compiled, input, options ?? {});

	let queue: Promise<unknown> = Promise.resolve();
	const serial = <T>(run: () => Promise<T>): Promise<T> => {
		const result = queue.then(run);
		queue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};

	const fail = (): never => {
		throw session.error;
	};

	const outputOf = (path: string, state: Record<string, unknown>) => {
		const branches = session.branchesOf(path);
		if (!branches) return state[path];
		const out: Record<string, unknown> = {};
		for (const branch of branches) out[branch] = state[branch];
		return out;
	};

	const snapshotOf = () => session.snapshot() as WalkState<P>;

	const step = (ran: string | undefined): WalkStep<P> => {
		const path = ran ?? "";
		const state = snapshotOf();
		return {
			path,
			output: outputOf(path, state as Record<string, unknown>),
			state,
			done: session.finished,
		};
	};

	const advance = async (): Promise<WalkStep<P>> => {
		if (session.finished) throw new Error("walker: run already finished");
		session.target = undefined;
		session.start();
		await session.waitFor(
			() => session.paused !== undefined || session.finished,
		);
		if (session.finished) return session.failed ? fail() : step(undefined);
		const ran = session.stage;
		session.release();
		await session.waitFor(
			() =>
				(session.paused !== undefined && session.isRoot(session.paused.path)) ||
				session.finished,
		);
		if (session.finished && session.failed) return fail();
		return step(ran);
	};

	const advanceTo = async (wanted: string): Promise<WalkPause> => {
		if (!compiled.byPath.has(wanted) || wanted === "") {
			throw new TypeError(`walker.until: unknown path "${wanted}"`);
		}
		session.start();
		for (;;) {
			await session.waitFor(
				() => session.paused !== undefined || session.finished,
			);
			const pause = session.paused;
			if (pause && pause.path === wanted) {
				session.target = undefined;
				return { path: wanted, state: { ...pause.state } };
			}
			if (session.finished) {
				if (session.failed) return fail();
				throw new Error(`walker.until: "${wanted}" was not reached`);
			}
			session.target = wanted;
			session.release();
		}
	};

	return {
		next: () => serial(advance),
		until: (path) => serial(() => advanceTo(path)),
		get state() {
			return snapshotOf();
		},
		get trail() {
			return session.trail();
		},
		get done() {
			return session.finished;
		},
		get error() {
			return session.error;
		},
		get output() {
			return session.output as OutputOf<P> | undefined;
		},
	};
}
