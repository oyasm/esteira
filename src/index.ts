export { systemClock } from "./clock";
export { type DeclarationCode, DeclarationError } from "./declare/compile";
export { codec } from "./declare/nodes";
export { pipe } from "./declare/pipe";
export type { Description } from "./domain/node";
export {
	type FailureInfo,
	type FailurePhase,
	failureOf,
	StepTimeout,
	SyncViolation,
	UnmatchedCase,
} from "./errors";
export { InvalidSpec } from "./json";
export { toMermaid } from "./observe/mermaid";
export {
	type Monitor,
	type MonitorNode,
	type MonitorOptions,
	monitor,
	type RunStatus,
	type RunSummary,
	type RunView,
} from "./observe/monitor";
export { renderTree } from "./observe/render";
export { SnapshotMismatch, type SnapshotMismatchReason } from "./resume";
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
import "./events";
import "./snapshot";
import "./resume";
import "./json";
