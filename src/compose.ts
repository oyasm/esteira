/**
 * Composition root: wires the use cases of every layer into the pipes with one explicit call. declare cannot
 * import exec, persist, spec or observe, so the outermost module does it: index.ts and the test helpers
 * import `pipe` from here, which guarantees the pipes are configured by the time they are used.
 * Layer: composition (unrestricted).
 */
import { configurePipes, type PipeUseCases } from "./declare/pipe";
import { execute } from "./exec/driver-async";
import { executeSync } from "./exec/driver-sync";
import { makePrepare } from "./exec/prepare";
import { createSink } from "./observe/events";
import { createResume } from "./persist/resume";
import { createCheckpoint } from "./persist/snapshot";
import { fromJSON } from "./spec/build";
import { toJSON } from "./spec/serialize";

/** @internal Builds the hooks of a run (sink and checkpoint included): run, runFrom, resume and the test walker use it. */
export const prepare = makePrepare(createSink, createCheckpoint);

/** @internal The use cases every pipe is configured with. */
export const useCases: PipeUseCases = {
	execute,
	executeSync,
	prepare,
	resume: createResume(prepare),
	toJSON,
	fromJSON,
};

configurePipes(useCases);

export { pipe } from "./declare/pipe";
