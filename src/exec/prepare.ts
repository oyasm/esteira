/**
 * prepare(): builds the Internal of a run from the sink, checkpoint and suspension factories the composition
 * root hands in (exec cannot import observe or persist). Used by run and runFrom, by resume and by the
 * test walker, so every entry point creates the hooks the same way. Layer: exec.
 */
import type {
	CreateCheckpoint,
	CreateSink,
	CreateSuspend,
	Internal,
	Prepare,
} from "./hooks";

export function makePrepare(
	createSink: CreateSink,
	createCheckpoint: CreateCheckpoint,
	createSuspend?: CreateSuspend,
): Prepare {
	return (pipe, options, extra) => {
		const internal: Internal = {};
		const sink = createSink(options?.observers, options?.capture, pipe);
		if (sink) internal.sink = sink;
		const checkpoint = createCheckpoint(pipe, options);
		if (checkpoint) internal.checkpoint = checkpoint;
		const suspend = createSuspend?.(pipe, options);
		if (suspend) internal.suspend = suspend;
		return extra ? Object.assign(internal, extra) : internal;
	};
}
