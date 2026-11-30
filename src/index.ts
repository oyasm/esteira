/**
 * esteira: typed pipes of named steps. The root entry exports what every user needs: pipe (with pipe.sync
 * and pipe.fromJSON), codec, failureOf and EsteiraError, plus the types to name them. Monitoring and
 * rendering live in esteira/observe, spec validation in esteira/spec, test helpers in esteira/testing.
 */
export { pipe } from "./compose";
export { codec } from "./declare/nodes";
export {
	EsteiraError,
	type EsteiraErrorCode,
	type FailureInfo,
	failureOf,
} from "./domain/errors";
export type {
	Context,
	Observer,
	PathsOf,
	Pipe,
	PipeEvent,
	RunOptions,
	Snapshot,
	StateAt,
	StateOf,
	StepsOf,
} from "./types";
