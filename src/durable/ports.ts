/**
 * The ports of durable runs: the interfaces a host implements to keep runs across processes (RunStore,
 * EventStore, Scheduler), to start them from outside (Trigger) and to drive an engine from afar (Transport,
 * with Command and Reply). The library implements none of them: no database, queue or timer lives here, only
 * the shapes the engine (engine.ts) works over. Every value that crosses a port is JSON data, so any store,
 * queue or wire can carry it. Every method is asynchronous: the durable engine runs only async.
 * Layer: durable (types only; no value of this module exists at runtime).
 */
import type { SnapshotData, WaitInfo } from "../domain/snapshot";
import type { PipeEvent } from "../types";
import type { Command, Reply } from "./protocol";

/**
 * Where a durable run is: "running" (a worker holds it, or held it when it crashed), "ok" (finished, with
 * output), "error" (failed, retryable), "suspended" (stopped at waits without a signal) or "cancelled"
 * (compensated by engine.cancel, or by an expired deadline).
 */
export type RunStatus = "running" | "ok" | "error" | "suspended" | "cancelled";

/** An error as a port carries it: plain data, never the error object. */
export interface ErrorInfo {
	/** The name of the error ("TypeError", "EsteiraError"). */
	name: string;
	/** The code of an EsteiraError (or a string `code` of any other error). */
	code?: string;
	/** The message of the error. */
	message: string;
}

/**
 * A durable run as the RunStore keeps it: plain JSON data. Treat it as immutable: the engine always writes a
 * new record, and a store should keep a copy, not the object it was given.
 */
export interface RunRecord {
	/** Id of the run: ctx.runId in every step, the runId of its snapshots and events. */
	runId: string;
	/** Name of the pipe, a key of the engine's pipes. */
	pipe: string;
	/**
	 * Version of the pipe the run goes on with (manual, or the structural hash): the current version when it
	 * starts, then the version that claimed it last (signal, retry, cancel), which may be a later one after a
	 * migration. To pick that version, the engine reads the version of the snapshot (this one, for a run
	 * without a snapshot).
	 */
	version: string;
	/** Where the run is. */
	status: RunStatus;
	/** The entry the run was given (a retry with no snapshot starts again from it). */
	input: unknown;
	/** The key start was given: a second start with it gives this run back instead of starting another. */
	idempotencyKey?: string;
	/** The last snapshot persisted: after each checkpoint, and the final one of a suspended or failed run. */
	snapshot?: SnapshotData;
	/** The waits a suspended run stopped at (path, token, data, deadline); empty otherwise. */
	waits: WaitInfo[];
	/** Why the run failed (status "error"), or the first undo that failed (status "cancelled"). */
	error?: ErrorInfo;
	/** The output of the pipe (status "ok"); it must be JSON data for a store that serializes. */
	output?: unknown;
	/** Incremented by every write; RunStore.update only writes over the revision it expects (CAS). */
	revision: number;
	/** When the run was created, in ms of the engine clock. */
	createdAt: number;
	/** When the record was last written, in ms of the engine clock. */
	updatedAt: number;
}

/** Which runs RunStore.list gives: filters, and a page. */
export interface RunQuery {
	/** Only runs of this pipe. */
	pipe?: string;
	/** Only runs with this status. */
	status?: RunStatus;
	/** The cursor of the previous page (RunPage.cursor); absent for the first page. */
	cursor?: string;
	/** At most this many runs (the store picks a default and a maximum). */
	limit?: number;
}

/** A page of runs, in the order they were created. */
export interface RunPage {
	/** The runs of this page. */
	runs: RunRecord[];
	/** Pass it as RunQuery.cursor for the next page; absent on the last page. */
	cursor?: string;
}

/**
 * Keeps the records of durable runs. Every write goes through a revision check (compare-and-set), which is the
 * only lease the engine needs: two workers may load the same run, but only the first write of a revision wins,
 * and the loser stops without writing.
 */
export interface RunStore {
	/**
	 * Inserts a new run (revision 0), unless a run with its runId, or with its idempotencyKey, already exists:
	 * then nothing is written and the existing run is given back. Atomic.
	 */
	create(record: RunRecord): Promise<{ created: boolean; record: RunRecord }>;
	/** The run with this id, or undefined. */
	get(runId: string): Promise<RunRecord | undefined>;
	/**
	 * Writes record (whose revision is expectedRevision + 1) only if the stored run still has expectedRevision;
	 * resolves false, writing nothing, when it does not (another worker wrote first) or the run does not exist.
	 */
	update(record: RunRecord, expectedRevision: number): Promise<boolean>;
	/** The run with status "suspended" whose waits include this token, or undefined. */
	findWait(token: string): Promise<RunRecord | undefined>;
	/** Runs matching the query, a page at a time, in the order they were created. */
	list(query: RunQuery): Promise<RunPage>;
}

/**
 * An event of a run as the EventStore keeps it: the PipeEvent with its error as ErrorInfo and without the
 * description of run:start (engine describe gives it). Inputs and outputs are present only when the engine
 * captures (createEngine({ capture })), after its redact: what is stored is what an observer of a run with
 * that capture sees, so redact before anything sensitive reaches a store.
 */
export type RunEvent = PipeEvent extends infer E
	? E extends PipeEvent
		? Omit<E, "error" | "description"> & { error?: ErrorInfo }
		: never
	: never;

/** Keeps the events of runs, in order, per run: the history the engine gives. */
export interface EventStore {
	/** Adds events to the end of the history of a run, in order. */
	append(runId: string, events: RunEvent[]): Promise<void>;
	/** The events of a run in the order appended, skipping the first `after` (0 by default). */
	read(runId: string, after?: number): Promise<RunEvent[]>;
}

/**
 * A job of the scheduler: run engine.fire(job) at `at`. "deadline": a wait of the run has reached its deadline;
 * "wake": a sleep of the run has reached its time (the engine schedules these two); "retry" and "resume" are for
 * hosts: retry a failed run later, or resume a "running" run whose worker died.
 * @remarks open union: `reason` may gain members in a minor version; a switch over it needs a default.
 */
export interface Job {
	/** When the job is due, in ms of the engine clock. */
	at: number;
	/** The run the job is for. */
	runId: string;
	/** What the engine does when the job fires. */
	reason: "deadline" | "wake" | "retry" | "resume";
}

/**
 * Runs jobs later: when one is due, the host calls engine.fire(job) (at least once; a job that no longer
 * applies is a no-op, so a scheduler may deliver twice or late). fire resolves, leaving the run as it is,
 * also when no version of the pipe can resume the run ("snapshot-mismatch"): keeping such a job, to deliver
 * it again after a deploy that takes the run, is up to the scheduler.
 */
export interface Scheduler {
	/** Keeps the job until it is due; resolves its id. */
	schedule(job: Job): Promise<string>;
	/** Drops a job that has not fired; an unknown id is not an error. */
	cancel(id: string): Promise<void>;
}

/** Starts runs from outside (a queue, a webhook, a cron): engine.connect(trigger) wires it to engine.start. */
export interface Trigger {
	/**
	 * Calls start for every run to begin (with an idempotency key, when the source has one: a redelivery then
	 * gives the same run); resolves the function that stops it.
	 */
	subscribe(
		start: (pipe: string, input: unknown, key?: string) => Promise<void>,
	): () => void;
}

/** Which live events engine.subscribe and Transport.subscribe deliver: all, or of one run, or of one pipe. */
export interface EventFilter {
	/** Only events of this run. */
	runId?: string;
	/** Only events of runs of this pipe. */
	pipe?: string;
}

/**
 * Drives an engine from elsewhere (another process, a browser): the client side of engine.handle and
 * engine.subscribe, which are its server side. Every command and reply is JSON data.
 */
export interface Transport {
	/** Sends a command to the engine; resolves its reply (an error is a reply of type "error", never a rejection). */
	request(command: Command): Promise<Reply>;
	/** Delivers the live events that match filter as they are recorded; returns the function that stops it. */
	subscribe(
		filter: EventFilter,
		onEvent: (event: RunEvent) => void,
	): () => void;
}
