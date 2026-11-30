/**
 * What a run needs, decided once from the static facts of the pipe and the options of the run: whether to
 * record a trail, remember compensations, or take a resume path. Layer: exec.
 */
import { declaresCtx, hasUndo } from "../domain/facts";
import type { CompiledPipe } from "../domain/node";
import type { AnyRunOptions, Internal } from "./hooks";
import type { Replacing } from "./replace";

/**
 * The trail is recorded when somebody observes the run (sink, gate, checkpoint), reads ctx.trail, or may
 * suspend (the snapshot of a suspended run carries it).
 */
export function needsTrail(
	pipe: CompiledPipe,
	internal: Internal | undefined,
	replace: ReadonlyMap<string, Replacing> | undefined,
): boolean {
	return (
		internal?.sink !== undefined ||
		internal?.gate !== undefined ||
		internal?.checkpoint !== undefined ||
		usesCtx(pipe, replace) ||
		pipe.facts.waits
	);
}

function usesCtx(
	pipe: CompiledPipe,
	replace: ReadonlyMap<string, Replacing> | undefined,
): boolean {
	if (pipe.facts.usesCtx) return true;
	return (
		replace !== undefined &&
		[...replace.values()].some((found) => declaresCtx(found.node))
	);
}

/**
 * The run remembers the nodes it may compensate: some node of the pipe (or a replacement) has an undo, and
 * RunOptions.compensate is not false.
 */
export function compensates(
	pipe: CompiledPipe,
	options: AnyRunOptions,
	replace: ReadonlyMap<string, Replacing> | undefined,
): boolean {
	if (options.compensate === false) return false;
	if (pipe.facts.undos) return true;
	return (
		replace !== undefined &&
		[...replace.values()].some((found) => hasUndo(found.node))
	);
}

/** Restored outputs, preset choices or item counts: a resume, which the fast path does not handle. */
export function resuming(internal: Internal | undefined): boolean {
	return (
		internal?.restored !== undefined ||
		internal?.choices !== undefined ||
		internal?.counts !== undefined ||
		internal?.signals !== undefined ||
		internal?.waiting !== undefined
	);
}
