/**
 * prepare(): builds the Internal of a run from the sink factory and the checkpoint factory the composition
 * root hands in (exec cannot import observe or persist). Used by run and runFrom, by resume and by the
 * test walker, so every entry point creates the hooks the same way. Layer: exec.
 */
import type { CreateCheckpoint, CreateSink, Internal, Prepare } from "./hooks";

export function makePrepare(
	createSink: CreateSink,
	createCheckpoint: CreateCheckpoint,
): Prepare {
	return (pipe, options, extra) => {
		const internal: Internal = {};
		const sink = createSink(options?.observers, options?.capture, pipe);
		if (sink) internal.sink = sink;
		const checkpoint = createCheckpoint(pipe, options);
		if (checkpoint) internal.checkpoint = checkpoint;
		return extra ? Object.assign(internal, extra) : internal;
	};
}
