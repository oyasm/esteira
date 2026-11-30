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

export interface RunOptions<P> {
	observers?: readonly Observer[];
	signal?: AbortSignal;
	/** State of the mounting pipe, required when the pipe declares a Parent. */
	parent?: ParentOfPipe<P>;
	/** Events carry inputs and outputs only with capture, after redact. */
	capture?: true | { redact?: Redact };
	/** Replaces nodes by path (for tests). */
	replace?: { readonly [K in PathsOf<P>]?: Replacement };
	clock?: Clock;
	runId?: string;
	/** Called after each completed step and awaited before the next one (0.2); sync in a sync pipe. */
	onSnapshot?: (
		snapshot: Snapshot<P>,
	) => ModeOfPipe<P> extends "sync" ? SyncValue : unknown;
}
