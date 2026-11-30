/**
 * Options of run, runFrom and resume: observers, abort signal, parent state, capture, replacements by
 * path, clock, run id and the snapshot callback. Layer: declare (types only).
 */
import type { Context } from "../../domain/context";
import type { Mode, Redact } from "../../domain/node";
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
	 * Called with a snapshot after each completed step, and awaited before the next one (0.2);
	 * synchronous in a sync pipe. Save it to resume the run later with resume(snapshot).
	 */
	onSnapshot?: (
		snapshot: Snapshot<P>,
	) => ModeOfPipe<P> extends "sync" ? SyncValue : unknown;
}
