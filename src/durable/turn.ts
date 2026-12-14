/**
 * One turn of a durable run on a worker: what runs between claiming a run and writing how it ended. The pipe
 * runs with compensate: false and with an onSnapshot that persists every checkpoint over the last revision
 * (compare-and-set); the events it emits are buffered and appended after each successful write. A write that
 * loses the compare-and-set means another worker owns the run now: the turn stops (onSnapshot throws, so the
 * pipe runs nothing more), drops its buffered events and writes nothing. Layer: durable.
 */

import type { CancelOutcome } from "../declare/types/outcome";
import { EsteiraError } from "../domain/errors";
import type { SnapshotData, WaitInfo } from "../domain/snapshot";
import type { AnyPipe, Clock, Mode, Observer, RunOptions } from "../types";
import type {
	ErrorInfo,
	EventStore,
	RunEvent,
	RunRecord,
	RunStore,
	Scheduler,
} from "./ports";
import {
	errorInfo,
	nextRevision,
	type RecordChange,
	toRunEvent,
} from "./record";

/** What every turn works with: the ports, the clock, the capture of the engine and its live listeners. */
export interface Deps {
	readonly store: RunStore;
	readonly events?: EventStore;
	readonly scheduler?: Scheduler;
	readonly clock: Clock;
	readonly capture?: Options["capture"];
	/** Hands a recorded event to the live listeners of the engine. */
	publish(event: RunEvent, pipe: string): void;
}

type Options = RunOptions<AnyPipe>;

/**
 * What the engine calls on a pipe, with the snapshot in its plain form: every pipe of esteira fits (methods
 * compare their parameters both ways, and a typed snapshot is a SnapshotData).
 */
export interface DurablePipe {
	readonly mode: Mode;
	run(input: unknown, options?: Options): unknown;
	resume(snapshot: SnapshotData, options?: Options): unknown;
	cancel(
		snapshot: SnapshotData,
		options?: Options,
	): CancelOutcome | Promise<CancelOutcome>;
}

/** How a call of a pipe ended. */
type Outcome =
	| { status: "ok"; output: unknown }
	| { status: "suspended"; snapshot: SnapshotData; waits: readonly WaitInfo[] }
	| { status: "error"; error: unknown };

/** A call of the pipe (run or resume) with the options of the turn. */
export type Call = (options: Options) => unknown;

/** EsteiraError "conflict": another worker wrote the run first. */
export const lostRace = (runId: string): EsteiraError<"conflict"> =>
	new EsteiraError("conflict", { reason: "revision", runId });

/**
 * Takes a run for this worker: writes change over the revision it was read at.
 * @throws EsteiraError "conflict" (reason "revision") when another worker wrote it first.
 */
export async function claim(
	deps: Deps,
	record: RunRecord,
	change: RecordChange,
): Promise<RunRecord> {
	const next = nextRevision(record, change, deps.clock.now());
	if (!(await deps.store.update(next, record.revision)))
		throw lostRace(record.runId);
	return next;
}

interface Turn {
	readonly observer: Observer;
	/** Writes change over the latest revision, then appends the buffered events; false when the run was lost. */
	write(change: RecordChange): Promise<boolean>;
	current(): RunRecord;
}

function openTurn(deps: Deps, claimed: RunRecord): Turn {
	let current = claimed;
	let queue: Promise<unknown> = Promise.resolve();
	const buffer: RunEvent[] = [];
	const flush = async () => {
		const batch = buffer.splice(0);
		if (batch.length === 0) return;
		await deps.events?.append(current.runId, batch);
		for (const event of batch) deps.publish(event, current.pipe);
	};
	const writeNow = async (change: RecordChange) => {
		const next = nextRevision(current, change, deps.clock.now());
		if (!(await deps.store.update(next, current.revision))) {
			buffer.length = 0;
			return false;
		}
		current = next;
		await flush();
		return true;
	};
	return {
		observer: (event) => {
			buffer.push(toRunEvent(event));
		},
		// Checkpoints of parallel branches may overlap: writes go one at a time, each over the last revision.
		write(change) {
			const written = queue.then(() => writeNow(change));
			queue = written.catch(() => undefined);
			return written;
		},
		current: () => current,
	};
}

/** Runs the call, sync or async, and gives how it ended without throwing. */
async function settle(call: () => unknown): Promise<Outcome> {
	try {
		return { status: "ok", output: await call() };
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "suspended")
			return {
				status: "suspended",
				snapshot: error.details.snapshot,
				waits: error.details.waits,
			};
		return { status: "error", error };
	}
}

function endOf(outcome: Outcome, last: SnapshotData | undefined): RecordChange {
	switch (outcome.status) {
		case "ok":
			return {
				status: "ok",
				output: outcome.output,
				waits: [],
				snapshot: last,
			};
		case "suspended":
			return {
				status: "suspended",
				snapshot: outcome.snapshot,
				waits: [...outcome.waits],
			};
		case "error":
			return {
				status: "error",
				error: errorInfo(outcome.error),
				waits: [],
				snapshot: last,
			};
	}
}

/**
 * Runs a claimed run (call: pipe.run or pipe.resume) to its end or suspension and writes how it ended;
 * resolves the run as it is now (the one another worker wrote, when this turn lost it). A sync pipe cannot
 * await a store, so its checkpoints are kept in memory and written once, at the end.
 */
export async function runTurn(
	deps: Deps,
	claimed: RunRecord,
	pipe: DurablePipe,
	call: Call,
): Promise<RunRecord> {
	const turn = openTurn(deps, claimed);
	let last = claimed.snapshot;
	let lost: Error | undefined;
	const persist = async (snapshot: SnapshotData) => {
		last = snapshot;
		if (lost) throw lost;
		if (await turn.write({ snapshot })) return;
		lost = lostRace(claimed.runId);
		throw lost;
	};
	const remember = (snapshot: SnapshotData) => {
		last = snapshot;
	};
	const outcome = await settle(() =>
		call({
			runId: claimed.runId,
			clock: deps.clock,
			capture: deps.capture,
			observers: [turn.observer],
			compensate: false,
			onSnapshot: pipe.mode === "sync" ? remember : persist,
		}),
	);
	if (lost || !(await turn.write(endOf(outcome, last))))
		return (await deps.store.get(claimed.runId)) ?? turn.current();
	await scheduleDeadlines(deps, turn.current(), claimed.waits);
	return turn.current();
}

/**
 * Compensates a claimed run from its last snapshot (pipe.cancel) and writes it "cancelled", with the first
 * undo that failed as its error. When pipe.cancel throws, the run goes back to the status, version, snapshot
 * and waits it had and the error rises: a safety net, since the engine checks the snapshot against the pipe
 * before it claims the run.
 */
export async function cancelTurn(
	deps: Deps,
	claimed: RunRecord,
	previous: Pick<RunRecord, "status" | "version" | "snapshot" | "waits">,
	pipe: DurablePipe,
): Promise<RunRecord> {
	const turn = openTurn(deps, claimed);
	let failed: ErrorInfo | undefined;
	if (claimed.snapshot) {
		try {
			const result = await pipe.cancel(claimed.snapshot, {
				clock: deps.clock,
				capture: deps.capture,
				observers: [turn.observer],
			});
			const first = result.failed[0];
			if (first) failed = errorInfo(first.error);
		} catch (error) {
			const { status, version, snapshot, waits } = previous;
			await turn.write({ status, version, snapshot, waits });
			throw error;
		}
	}
	if (!(await turn.write({ status: "cancelled", waits: [], error: failed })))
		return (await deps.store.get(claimed.runId)) ?? turn.current();
	return turn.current();
}

/**
 * Schedules a "deadline" job for each wait with a deadline, and a "wake" job for each sleep, that the run was not
 * already waiting on.
 */
async function scheduleDeadlines(
	deps: Deps,
	record: RunRecord,
	before: readonly WaitInfo[],
): Promise<void> {
	if (!deps.scheduler || record.status !== "suspended") return;
	const known = new Set(before.map((wait) => wait.token));
	for (const wait of record.waits) {
		if (known.has(wait.token)) continue;
		if (wait.deadline !== undefined)
			await deps.scheduler.schedule({
				at: wait.deadline,
				runId: record.runId,
				reason: "deadline",
			});
		if (wait.until !== undefined)
			await deps.scheduler.schedule({
				at: wait.until,
				runId: record.runId,
				reason: "wake",
			});
	}
}
