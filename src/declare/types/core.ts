/**
 * The pipe value and the basics every other type file builds on: clock, observer and events, codec, the
 * phantom keys that carry static information (pipeTypes, parentType), the context derived from a state, and
 * the Pipe interface itself. Layer: declare (types only; no value of this module exists at runtime).
 */
import type { Context, NodeStatus } from "../../domain/context";
import type { Description, Mode, NodeKind } from "../../domain/node";
import type { RunOptions } from "./options";
import type { CancelOutcome, RunOutcome } from "./outcome";
import type { Snapshot } from "./snapshot";
import type { PipeSpec, Registry } from "./spec";
import type { StateAt, StepsOf } from "./state";

// ---------- basics ----------

/** The time source of a run (RunOptions.clock): every now(), retry delay and timeout goes through it. */
export interface Clock {
	/** Current time in ms (Date.now() by default). */
	now(): number;
	/** Resolves after ms; rejects with signal.reason when the signal aborts (at once if it already is). */
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** A function that receives every event of a run (RunOptions.observers). An observer that throws is ignored. */
export type Observer = (event: PipeEvent) => void;

/**
 * An event of a run, discriminated by `type`: run:start and run:end once per run; node:start, node:retry,
 * node:choice and node:end per node; node:items when a map has its list; node:undo when a failed run (or
 * pipe.cancel) compensates a node. Inputs and outputs are present only when the run captures.
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
export type PipeEvent =
	| {
			/** The run started (or resumed). */
			type: "run:start";
			/** Id of the run (RunOptions.runId, or a generated one). */
			runId: string;
			/** Name of the pipe. */
			pipe: string;
			/** "async" or "sync". */
			mode: Mode;
			/** True when the run resumes from a snapshot. */
			resumed: boolean;
			/** When it happened, from the run clock (ms). */
			at: number;
			/** Static tree of the pipe, for observers that draw it. */
			description?: Description;
	  }
	| {
			/** The run ended. */
			type: "run:end";
			/** Id of the run. */
			runId: string;
			/** Name of the pipe. */
			pipe: string;
			/** How the run ended; "suspended": it stopped at a wait without its signal (EsteiraError "suspended"). */
			status: "ok" | "error" | "aborted" | "suspended";
			/** Ms from run:start. */
			duration: number;
			/** The error the run failed with. */
			error?: unknown;
			/** When it happened, from the run clock (ms). */
			at: number;
	  }
	| {
			/** An attempt of a node started. */
			type: "node:start";
			/** Id of the run. */
			runId: string;
			/** Full path of the node. */
			path: string;
			/** The node's key. */
			name: string;
			/** What the node is. */
			kind: NodeKind;
			/** Attempt number, from 1. */
			attempt: number;
			/** When it happened, from the run clock (ms). */
			at: number;
			/** What the node receives, when the run captures. */
			input?: unknown;
	  }
	| {
			/** An attempt failed and another one follows after delay. */
			type: "node:retry";
			/** Id of the run. */
			runId: string;
			/** Full path of the node. */
			path: string;
			/** The attempt that failed. */
			attempt: number;
			/** Ms until the next attempt. */
			delay: number;
			/** The error of the failed attempt. */
			error: unknown;
			/** When it happened, from the run clock (ms). */
			at: number;
	  }
	| {
			/** A map has its list: count items will run (or be restored), at paths "path/~0" to "path/~(count-1)". */
			type: "node:items";
			/** Id of the run. */
			runId: string;
			/** Full path of the map. */
			path: string;
			/** How many items the list has. */
			count: number;
			/** When it happened, from the run clock (ms). */
			at: number;
	  }
	| {
			/** A strategy chose a case. */
			type: "node:choice";
			/** Id of the run. */
			runId: string;
			/** Full path of the strategy. */
			path: string;
			/** The case key chosen ("otherwise" for the fallback). */
			choice: string;
			/** When it happened, from the run clock (ms). */
			at: number;
	  }
	| {
			/**
			 * The undo of a completed node ran, because the run failed (before its run:end) or pipe.cancel compensated
			 * a snapshot: "ok" (the node is now "undone") or "error" (the failure is in failureOf(error).compensation).
			 */
			type: "node:undo";
			/** Id of the run. */
			runId: string;
			/** Full path of the compensated node. */
			path: string;
			/** How the undo ended. */
			status: "ok" | "error";
			/** Ms the undo took. */
			duration: number;
			/** What the undo threw (status "error"). */
			error?: unknown;
			/** When it happened, from the run clock (ms). */
			at: number;
	  }
	| {
			/** A node ended: ok, error, aborted, timeout, skipped, restored or suspended. */
			type: "node:end";
			/** Id of the run. */
			runId: string;
			/** Full path of the node. */
			path: string;
			/** How the node ended. */
			status: NodeStatus;
			/** The last attempt. */
			attempt: number;
			/** Ms from its node:start. */
			duration: number;
			/** When it happened, from the run clock (ms). */
			at: number;
			/** What the node returned, when the run captures. */
			output?: unknown;
			/** The error it ended with. */
			error?: unknown;
	  };

/** Converts a step output to plain data for snapshots, and back. Build one with codec(encode, decode). */
export interface Codec<Out = unknown, Encoded = unknown> {
	/** The form of the output stored in snapshots. */
	encode(value: Out): Encoded;
	/** The output back from its stored form, on resume. */
	decode(data: Encoded): Out;
}

// ---------- phantom keys (types only; "declare" emits no code) ----------

/** Type-only key of the static information of a pipe. Never present at runtime. */
export declare const pipeTypes: unique symbol;
/** Type-only key that carries the Parent of a pipe inside its state type. */
export declare const parentType: unique symbol;

export type WithParent<P> = { readonly [parentType]?: P };
export type ParentOf<S> = S extends { readonly [parentType]?: infer P }
	? P
	: unknown;
export type Ctx<S> = Context<ParentOf<S>>;

type Primitive = string | number | boolean | bigint | symbol | null | undefined;
/** What a step of a sync pipe may return: anything but a thenable. */
// biome-ignore lint/suspicious/noConfusingVoidType: a sync step may return void
export type SyncValue = Primitive | void | (object & { then?: never });
export type Ret<M extends Mode> = M extends "sync" ? SyncValue : unknown;
export type AllowedMode<M extends Mode> = M extends "sync" ? "sync" : Mode;

// ---------- the pipe value ----------

/** Static information of a pipe. Functions make "in" and "needs" contravariant. */
export interface PipeTypes<E, O, P, M extends Mode, St> {
	in: (entry: E) => void;
	entry: E;
	out: O;
	needs: (parent: P) => void;
	mode: M;
	stages: St;
}

export type Result<M extends Mode, O> = M extends "sync" ? O : Promise<O>;
/** run(input, options) needs options.parent when the pipe declares a Parent. */
export type RunArgs<Self, Parent> = unknown extends Parent
	? [options?: RunOptions<Self>]
	: [options: RunOptions<Self> & { parent: Parent }];

/**
 * A declared pipe: its static types (entry, output, parent, stages, mode) and the methods that run it,
 * resume it and describe it. Build one with pipe(name)(...stages), pipe.sync or fromJSON.
 */
export interface Pipe<
	Entry,
	Output,
	Parent = unknown,
	Stages = unknown,
	M extends Mode = Mode,
> {
	/** Static information of the pipe, for the types only: never present at runtime. */
	readonly [pipeTypes]: PipeTypes<Entry, Output, Parent, M, Stages>;
	/** The name given to pipe(name). */
	readonly name: string;
	/** "async" (run returns a promise) or "sync" (run returns the output). */
	readonly mode: M;
	/**
	 * Runs the pipe with input and returns its output (the value of the last stage); a sync pipe returns it
	 * directly. Errors of your steps rise unwrapped; failureOf(error) tells where the run failed.
	 * @throws EsteiraError "timeout" when a step runs out of time, "unmatched-case" when a strategy has no
	 * case for its key, "sync-violation" when something async reaches a sync pipe, "suspended" when the run
	 * reaches a wait without its signal (details.snapshot and details.waits; start() gives it as an outcome).
	 * @example
	 * const receipt = await checkout.run(
	 *   { userId: "u1" },
	 *   { observers: [log], onSnapshot: (snapshot) => save(snapshot) },
	 * );
	 */
	run(
		input: Entry,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, Output>;
	/**
	 * Runs the pipe like run, but never rejects (a sync pipe never throws): gives how the run ended, as
	 * { status: "ok", output }, { status: "suspended", snapshot, waits } (a wait without its signal), or
	 * { status: "error", error, snapshot? }. For hosts that keep suspension out of exceptions.
	 * @example
	 * const outcome = await approvals.start({ orderId: "o1" });
	 * if (outcome.status === "suspended") {
	 *   await store.save(outcome.snapshot); // later: approvals.resume(snapshot, { signals: { approval: answer } })
	 * }
	 */
	start(
		input: Entry,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, RunOutcome<Pipe<Entry, Output, Parent, Stages, M>>>;
	/** Starts at a top-level step with the state it would receive (for tests): no snapshot, version or codec. */
	runFrom<K extends StepsOf<Pipe<Entry, Output, Parent, Stages, M>>>(
		path: K,
		state: StateAt<Pipe<Entry, Output, Parent, Stages, M>, K>,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, Output>;
	/**
	 * Resumes a run from a snapshot taken by onSnapshot (0.2): the steps it holds are restored, not run again,
	 * and the run keeps its runId. The pipe must have the same structure as when the snapshot was taken.
	 * @throws EsteiraError "snapshot-mismatch" for a malformed snapshot, one of another pipe, one taken
	 * before the structure of the pipe changed, or a signal for nothing waiting (reason "signal"); the error of
	 * the validate of a wait that refuses its payload (failureOf phase "signal", path of the wait), thrown before
	 * any step runs, with every signal refused and the snapshot still valid; and whatever run throws
	 * ("suspended" again when a wait still has no signal).
	 * @example
	 * try {
	 *   await checkout.run(input, { onSnapshot: (s) => store.save(s) });
	 * } catch {
	 *   await checkout.resume(store.last()); // runs only what had not finished
	 * }
	 * await approvals.resume(snapshot, { signals: { approval: { approved: true } } }); // answers a wait
	 */
	resume(
		snapshot: Snapshot<Pipe<Entry, Output, Parent, Stages, M>>,
		...options: RunArgs<Pipe<Entry, Output, Parent, Stages, M>, Parent>
	): Result<M, Output>;
	/**
	 * Compensates a run from its snapshot (saga), without running any step: calls the undo of each node the
	 * snapshot holds as completed, last completed first, with its output decoded by its codec. For a run that
	 * suspended and will not be resumed, or one that failed with `compensate: false` (a failed run otherwise
	 * compensated itself already, and cancelling its snapshot again is safe: nodes whose last entry is "undone"
	 * are skipped, so nothing is undone twice). A failed undo does not stop the
	 * others. Gives the paths undone and the undos that failed; a sync pipe returns it directly, and its undos
	 * must be synchronous. Observers get node:undo; options.parent is the ctx.parent of top-level undos.
	 * @throws EsteiraError "snapshot-mismatch" for a snapshot this pipe cannot resume (rejected, in an async pipe).
	 * @example
	 * const outcome = await booking.start(input);
	 * if (outcome.status === "suspended" && expired(outcome.waits)) {
	 *   const { compensated, failed } = await booking.cancel(outcome.snapshot);
	 * }
	 * @see README "Compensation (saga)"
	 */
	cancel(
		snapshot: Snapshot<Pipe<Entry, Output, Parent, Stages, M>>,
		options?: RunOptions<Pipe<Entry, Output, Parent, Stages, M>>,
	): Result<M, CancelOutcome>;
	/** Static tree of the pipe, without running anything. */
	describe(): Description;
	/**
	 * The JSON spec of the pipe. A pipe built by fromJSON gives its spec back. In a pipe declared in
	 * TypeScript, a node JSON cannot name is opaque ({ opaque, path, reason }, which fromJSON refuses); with
	 * `registry`, a step function, a wait validate, an undo of one parameter, a retry condition or a codec that
	 * the registry holds is written by its name there, so such a pipe becomes a spec fromJSON loads over the
	 * same registry. Selectors, predicates, map lists and `from` functions stay opaque: JSON writes them as
	 * paths and expressions. JSON.stringify(pipe) calls it without a registry.
	 * @example
	 * const registry = { functions: { findUser, charge } };
	 * const flow = pipe<Order>("flow")({ user: findUser }, { charge: { run: charge, retry: { times: 2 } } });
	 * flow.toJSON({ registry }); // { name: "flow", mode: "async", stages: [{ user: { use: "findUser" } }, ...] }
	 */
	toJSON(options?: {
		/** The registry whose functions, retry conditions and codecs are written by name. */
		readonly registry?: Registry;
	}): PipeSpec;
}

/** Any pipe, whatever its types. */
// biome-ignore lint/suspicious/noExplicitAny: any pipe, whatever its types
export type AnyPipe = Pipe<any, any, any, any, Mode>;
/** A pipe with no static types: what fromJSON gives. State, entry and output are unknown. */
export type UntypedPipe<M extends Mode = Mode> = Pipe<
	unknown,
	unknown,
	unknown,
	unknown,
	M
>;
