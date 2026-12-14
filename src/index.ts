/**
 * esteira: typed pipes of named steps. The root entry exports what every user needs: pipe (with pipe.sync),
 * codec, failureOf and EsteiraError, plus the types to name them. Monitoring and rendering live in
 * @esteira/core/observe, JSON specs (fromJSON, validateSpec) in @esteira/core/spec, test helpers in
 * @esteira/core/testing.
 */
export { pipe } from "./compose";
export { codec } from "./declare/nodes";
export {
	EsteiraError,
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
	RunOutcome,
	Snapshot,
	StateAt,
	StateOf,
	StepsOf,
} from "./types";
