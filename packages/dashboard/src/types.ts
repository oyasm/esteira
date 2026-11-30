/**
 * Names for the shapes of @esteira/core/durable the dashboard reads (derived from Transport, so they follow it), and
 * the JSON Schema subset the action forms understand. Layer: dashboard
 */
import type { RunRecord, Transport } from "@esteira/core/durable";

export type { RunRecord, Transport };
/** A command of the protocol of Transport.request. */
export type Command = Parameters<Transport["request"]>[0];
/** The reply to a command. */
export type Reply = Awaited<ReturnType<Transport["request"]>>;
/** A recorded event of a run, as Transport.subscribe and the history command give it. */
export type RunEvent = Parameters<Parameters<Transport["subscribe"]>[1]>[0];
/** The status of a durable run. */
export type RunStatus = RunRecord["status"];

/** The part of JSON Schema the wait forms read: an object of string, number, integer, boolean or enum fields. */
export interface JSONSchema {
	type?: string | string[];
	title?: string;
	description?: string;
	enum?: unknown[];
	default?: unknown;
	required?: string[];
	properties?: Record<string, JSONSchema>;
}

/** Every status a run can have, in the order the filter lists them. */
export const RUN_STATUSES: readonly RunStatus[] = [
	"running",
	"suspended",
	"error",
	"ok",
	"cancelled",
];
