/**
 * The protocol of Transport and engine.handle: the commands an engine accepts and the replies it gives, as
 * unions of JSON data discriminated by `type`. Layer: durable (types only).
 */
import type { Description } from "../domain/node";
import type { PipeSpec } from "../types";
import type {
	ErrorInfo,
	RunEvent,
	RunPage,
	RunQuery,
	RunRecord,
} from "./ports";

/** Which wait a signal answers: by its token, or by its run and path. */
export type SignalTarget =
	| {
			/** Token of the wait (RunRecord.waits). */
			token: string;
	  }
	| {
			/** The run of the wait. */
			runId: string;
			/** Full path of the wait ("approval", "lines/~2/check"). */
			path: string;
	  };

/** A command for an engine; each mirrors the engine method of the same name. */
export type Command =
	| {
			/** engine.start: starts a run of a pipe (or gives the run of the idempotency key back). */
			type: "start";
			/** Name of the pipe. */
			pipe: string;
			/** The entry of the run. */
			input: unknown;
			/** Id of the new run; generated when absent. */
			runId?: string;
			/** A second start with this key gives the first run back. */
			idempotencyKey?: string;
	  }
	| ({
			/** engine.signal: answers a wait, by its token or by the run and the path of the wait. */
			type: "signal";
			/** The answer, checked by the validate of the wait. */
			payload: unknown;
	  } & SignalTarget)
	| {
			/** engine.retry, engine.cancel or engine.get, on one run. */
			type: "retry" | "cancel" | "get";
			/** The run. */
			runId: string;
	  }
	| {
			/** engine.list: a page of runs. */
			type: "list";
			/** Filters and page. */
			query?: RunQuery;
	  }
	| {
			/** engine.history: the recorded events of a run. */
			type: "history";
			/** The run. */
			runId: string;
			/** Skip this many events (the ones the caller already has). */
			after?: number;
	  }
	| {
			/** pipe.describe() or pipe.toJSON() of a pipe of the engine. */
			type: "describe" | "spec";
			/** Name of the pipe. */
			pipe: string;
	  };

/** The reply to a Command, discriminated by `type`. */
export type Reply =
	| {
			/** To start, signal, retry, cancel and get. */
			type: "run";
			/** The run as it is now; absent when get found none. */
			run?: RunRecord;
	  }
	| ({
			/** To list. */
			type: "runs";
	  } & RunPage)
	| {
			/** To history. */
			type: "events";
			/** The events, in order. */
			events: RunEvent[];
	  }
	| {
			/** To describe. */
			type: "description";
			/** The static tree of the pipe. */
			description: Description;
	  }
	| {
			/** To spec. */
			type: "spec";
			/** The JSON spec of the pipe. */
			spec: PipeSpec;
	  }
	| {
			/** The command failed (a conflict, an unknown pipe, a bad signal...). */
			type: "error";
			/** What it failed with, with the details of an EsteiraError. */
			error: ErrorInfo & { details?: unknown };
	  };
