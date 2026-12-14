/**
 * Public and internal types of Esteira. Types only: no value of this module exists at runtime.
 *
 * This module is a barrel: the types live in src/declare/types/, one file per subject, and are re-exported
 * here unchanged so that every import of "./types" keeps working:
 * - core.ts: clock, events, codec, phantom keys and the Pipe value;
 * - stage.ts: node shapes (pipes accepted as nodes included), the key guard and node outputs;
 * - check.ts: validation of a stage (rule A2);
 * - declare.ts: the state a stage adds (rule A1), the twelve overloads shared by the declarator and .pipe (Chain),
 *   the inferred output and the factory;
 * - state.ts: step names, states and paths by type;
 * - snapshot.ts: typed snapshots and their runtime form;
 * - options.ts: run options;
 * - outcome.ts: the outcome of start();
 * - spec.ts: the JSON spec and the registry.
 * Types that belong to the domain (Mode, NodeKind, Context, ...) are only re-exported, never redeclared.
 *
 * The declaration surface is variadic, `pipe<Entry, Output, Parent>(name)(stage1, ..., stage12)`, continued by
 * `.pipe(stage1, ..., stage12)`, with nodes written as object literals. It relies on two rules that must not be removed (see docs/plans/prova-tipos):
 * - A1: while the type of an earlier stage is still its provisional constraint, the state it adds is `any`
 *   (`Added`). Without it, overload resolution rejects non-lambda values in later stages and inference collapses.
 * - A2: the validation intersected into each parameter is split in two distributive conditionals (`Check`),
 *   each with one non-trivial branch. A single conditional with two branches makes the stage fall back to its
 *   constraint.
 * These types are sensitive: change them in small steps and run the type tests and tests/type-perf each time.
 */

export type { Check } from "./declare/types/check";
export type {
	AllowedMode,
	AnyPipe,
	Clock,
	Codec,
	Ctx,
	Observer,
	ParentOf,
	Pipe,
	PipeEvent,
	PipeTypes,
	parentType,
	pipeTypes,
	Result,
	Ret,
	RunArgs,
	SyncValue,
	UntypedPipe,
	WithParent,
} from "./declare/types/core";
export type {
	Added,
	BaseOf,
	Chain,
	Chainable,
	Chained,
	Declarator,
	FromJSON,
	Out,
	PipeFactory,
	S0,
} from "./declare/types/declare";
export type { Replacement, RunOptions } from "./declare/types/options";
export type { RunOutcome } from "./declare/types/outcome";
export type {
	NestedState,
	Snapshot,
	SnapshotData,
} from "./declare/types/snapshot";
export type {
	InlinePipeSpec,
	MapSpec,
	NodeSpec,
	OpaqueReason,
	OpaqueSpec,
	ParallelSpec,
	PipeRefSpec,
	PipeSpec,
	RegisteredFunction,
	Registry,
	SpecIssue,
	SpecPath,
	SpecPolicy,
	SpecRetry,
	StageSpec,
	StrategySpec,
	Template,
	UseSpec,
	ValueSpec,
	WhenSpec,
} from "./declare/types/spec";
export type {
	Case,
	EncOf,
	Fn,
	Guard,
	Keyed,
	Mount,
	NodeV,
	OutOf,
	ParallelStage,
	PipeAny,
	PipeSlot,
	Retry,
	Run,
	Settled,
	Stage,
	Strategy,
	Target,
	Wait,
	When,
} from "./declare/types/stage";
export type { PathsOf, StateAt, StateOf, StepsOf } from "./declare/types/state";
export type { Context, NodeStatus, TrailEntry } from "./domain/context";
export type {
	Description,
	Mode,
	NodeKind,
	Redact,
	RetryOptions,
	StepOptions,
} from "./domain/node";
export type {
	SchemaIssue,
	StandardResult,
	StandardSchema,
} from "./domain/schema";
export type { SuspendedWait, WaitInfo } from "./domain/snapshot";
