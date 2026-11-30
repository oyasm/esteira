/**
 * Type guards of the spec shapes the operations read: a pipe, a stage and a parallel stage. They replace the
 * casts that would otherwise vouch for a copy having the shape of the original. Layer: ui-model
 */
import type { PipeSpec } from "@esteira/core/spec";
import { isRecord } from "./pointer";
import type { ParallelStage, StageSpec } from "./types";

/** A pipe spec as far as the model reads one: a name and a list of stages (the root or an inline pipe). */
export const isPipeSpec = (value: unknown): value is PipeSpec =>
	isRecord(value) &&
	typeof value.name === "string" &&
	Array.isArray(value.stages);

/** A stage as far as the model reads one: an object (its keys are checked by validateSpec, not here). */
export const isStageSpec = (value: unknown): value is StageSpec =>
	isRecord(value);

/** The group form of a stage. */
export const isParallelStage = (stage: StageSpec): stage is ParallelStage =>
	isRecord(stage.parallel);
