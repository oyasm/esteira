/**
 * Options of run, runFrom and resume: observers, abort signal, parent state, capture, replacements by
 * path, clock, run id and the snapshot callback. Layer: declare (types only).
 */
import type { Context } from "../../domain/context";
import type { Mode, NodeKind, Redact } from "../../domain/node";
import type { Clock, Observer, pipeTypes, SyncValue } from "./core";
import type { Snapshot } from "./snapshot";
import type { PathsOf } from "./state";

type ModeOfPipe<Pp> = Pp extends { readonly [pipeTypes]: { mode: infer M } }
	? M
	: Mode;
type ParentOfPipe<Pp> = Pp extends {
	readonly [pipeTypes]: { needs: (parent: infer P) => void };
}
	? P
	: unknown;

/** What replace accepts for a path: a function or any node value. */
// biome-ignore lint/suspicious/noExplicitAny: a replacement reads whatever state the replaced node reads
export type Replacement = ((state: any, ctx: Context<any>) => unknown) | object;

/**
 * What a hook of the run is told about a node: its path, name, kind, the pipe that holds it, the run id and
 * the attempt (1-based). No input or output, so a hook can never leak a value.
 */
interface NodeInfo {
	readonly path: string;
	readonly name: string;
	readonly kind: NodeKind;
	readonly pipe: string;
	readonly runId: string;
	readonly attempt: number;
}

/** Options of run, runFrom and resume, for the pipe P. All are optional, except parent when P declares one. */
export interface RunOptions<P> {
	/** Functions that receive every event of the run (see PipeEvent); a monitor is one. */
	observers?: readonly Observer[];
	/**
	 * Aborts the run: active nodes see ctx.signal aborted and end "aborted", and the run rejects with the
	 * signal's reason.
	 */
	signal?: AbortSignal;
	/** State of the mounting pipe (ctx.parent), required when the pipe declares a Parent. */
	parent?: ParentOfPipe<P>;
	/**
	 * Puts inputs and outputs in the events (node:start input, node:end output); off by default.
	 * `{ redact }` passes each value through redact first. A node with capture: false is never captured.
	 */
	capture?: true | { redact?: Redact };
	/** Replaces nodes by path, nested ones included, with a function or any node value (for tests). */
	replace?: { readonly [K in PathsOf<P>]?: Replacement };
	/** The time source for now(), retry delays and timeouts; the system clock by default (manualClock in tests). */
	clock?: Clock;
	/** Id of the run, in every event and snapshot; generated when absent (resume keeps the snapshot's). */
	runId?: string;
	/**
	 * Wraps every attempt of every node (steps, parallel groups, nested pipes, strategies and whens): the
	 * hook calls `next()`, which runs the node and returns what the node returns, a value or a promise.
	 * Use it to keep a context open while the node runs (a trace span, a transaction). It runs after
	 * node:start of the attempt. An error thrown by the hook is the error of the node; one that comes out of
	 * next() passes unchanged. next() may be called once: a second call throws TypeError "esteira: around called next() twice". The hook may skip next() to short-circuit the node: what it returns becomes the node's output. In a sync pipe the hook must be synchronous: a promise from it is an
	 * EsteiraError "sync-violation". Without it the run costs nothing extra.
	 */
	around?: (node: NodeInfo, next: () => unknown) => unknown;
	/**
	 * `false` turns every retry of the run off (a node's `retry` is ignored, its timeout stays), for a run
	 * inside a transaction that must not repeat a step.
	 */
	retry?: false;
	/**
	 * `false` turns compensation off: a failed run rejects without calling the `undo` of the nodes that
	 * completed (pipe.cancel(snapshot) can compensate it later).
	 * @see README "Compensation (saga)"
	 */
	compensate?: false;
	/**
	 * Only for resume: paths to run again although the snapshot holds them, with everything below them (a
	 * branch of a group with settle that failed, an item of a map). Ignored by run and runFrom.
	 * @throws TypeError (rejected, in an async pipe) when a path is not a node of the pipe.
	 * @example await checkout.resume(snapshot, { rerun: ["orders"] });
	 */
	rerun?: readonly PathsOf<P>[];
	/**
	 * Only for resume: the answers to the waits the snapshot stopped at, by the path of the wait or by its
	 * token (`snapshot.suspended`, the `waits` of a suspension). Each payload goes through the `validate`
	 * of its wait, and is the wait's output. A wait still without a signal suspends again, with the same token.
	 * Ignored by run and runFrom.
	 * @throws EsteiraError "snapshot-mismatch" with reason "signal" for a key that is not waiting in the snapshot.
	 * @example await flow.resume(snapshot, { signals: { approval: { approved: true, by: "ana" } } });
	 */
	signals?: { readonly [pathOrToken: string]: unknown };
	/**
	 * Called with a snapshot after each completed step, and awaited before the next one (0.2);
	 * synchronous in a sync pipe. Save it to resume the run later with resume(snapshot).
	 */
	onSnapshot?: (
		snapshot: Snapshot<P>,
	) => ModeOfPipe<P> extends "sync" ? SyncValue : unknown;
}
