export { systemClock } from "./clock";
export {
	type DeclarationCode,
	DeclarationError,
	type Description,
} from "./compile";
export {
	type FailureInfo,
	type FailurePhase,
	failureOf,
	StepTimeout,
	SyncViolation,
	UnmatchedCase,
} from "./errors";
export { codec } from "./nodes";
export { pipe } from "./pipe";
export type {
	AnyPipe,
	Clock,
	Codec,
	Context,
	InlinePipeSpec,
	Mode,
	NodeKind,
	NodeSpec,
	NodeStatus,
	Observer,
	OpaqueReason,
	OpaqueSpec,
	ParallelSpec,
	PathsOf,
	Pipe,
	PipeEvent,
	PipeRefSpec,
	PipeSpec,
	Redact,
	RegisteredFunction,
	Registry,
	Replacement,
	RetryOptions,
	RunOptions,
	Snapshot,
	SnapshotData,
	SpecIssue,
	SpecPath,
	SpecPolicy,
	SpecRetry,
	StageSpec,
	StateAt,
	StateOf,
	StepOptions,
	StepsOf,
	StrategySpec,
	SyncValue,
	Template,
	TrailEntry,
	UntypedPipe,
	UseSpec,
	ValueSpec,
	WhenSpec,
} from "./types";

// Installers, added by the coordinator as each part lands (each module installs itself on import):
import "./run";
import "./run-sync";
// import "./events";    // Part 3
// import "./snapshot";  // Part 4
// import "./resume";    // Part 4
// import "./json";      // Part 4
