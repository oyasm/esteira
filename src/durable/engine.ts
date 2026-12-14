/**
 * The durable engine: the use cases of durable runs (start, signal, retry, cancel, fire, get, list, history)
 * over the ports of ports.ts. Every command reads the run, claims it with a compare-and-set write, runs one
 * turn (turn.ts) and writes how it ended; the store's revision check is the only lease, so any number of
 * engines may share a store. Delivery is at least once per step: a step whose effect happened before its
 * checkpoint was written runs again on retry, with the same ctx.runId and ctx.path, so
 * `${ctx.runId}:${ctx.path}` is its idempotency key. Layer: durable.
 */
import { EsteiraError } from "../domain/errors";
import { systemClock } from "../exec/clock";
import type { AnyPipe, Clock, RunOptions } from "../types";
import { handleCommand } from "./handle";
import type {
	EventFilter,
	EventStore,
	Job,
	RunEvent,
	RunPage,
	RunQuery,
	RunRecord,
	RunStatus,
	RunStore,
	Scheduler,
	Trigger,
} from "./ports";
import type { Command, Reply, SignalTarget } from "./protocol";
import { admitSignal } from "./signal";
import { cancelTurn, claim, type Deps, runTurn } from "./turn";
import { claimOf, pipeTable, resolveRun, versionsNamed } from "./versions";

/** What createEngine needs: the pipes it runs, by name, and the ports it runs them over. */
export interface EngineOptions {
	/**
	 * The pipes the engine runs, by the name commands use (usually pipe.name). A list gives several versions
	 * of one pipe, the current one first: new runs start with the current one, and a stored run goes on with
	 * the version of its snapshot while that version is in the list (runs of an old deploy drain on the old
	 * code), else with the current one, whose migrations (pipe(name, { migrate })) carry its snapshot
	 * forward. A run that none of them can resume is refused before it is claimed (EsteiraError
	 * "snapshot-mismatch"), and stays as it is.
	 * @example
	 * createEngine({ pipes: { checkout: [checkoutV2, checkoutV1] }, store });
	 */
	pipes: Readonly<Record<string, AnyPipe | readonly [AnyPipe, ...AnyPipe[]]>>;
	/** Where runs are kept. */
	store: RunStore;
	/** Where events are kept (history); without it, history is empty and only live listeners see events. */
	events?: EventStore;
	/** Where the deadlines of waits are scheduled; without it, nothing is scheduled. */
	scheduler?: Scheduler;
	/** The time source of the engine and of its runs (timestamps, deadlines, retry delays); the system clock by default. */
	clock?: Clock;
	/**
	 * Puts inputs and outputs in the recorded events, as RunOptions.capture does for observers; off by default.
	 * `{ redact }` runs before anything is stored or published.
	 */
	capture?: RunOptions<AnyPipe>["capture"];
}

/** A durable engine: runs pipes so that they survive the process, over the ports it was given. */
export interface Engine {
	/**
	 * Starts a run and resolves it once it ends or suspends. With an idempotencyKey (or a runId) that a run
	 * already has, nothing starts: that run is given back as it is.
	 * @throws TypeError when the engine has no pipe of that name.
	 */
	start(
		pipe: string,
		input: unknown,
		options?: { runId?: string; idempotencyKey?: string },
	): Promise<RunRecord>;
	/**
	 * Answers a wait of a suspended run (by token, or by runId and path) and resumes it. The payload goes
	 * through the validate of the wait before the run is claimed: when validate throws (or rejects), signal
	 * rejects with that same error (failureOf phase "signal", path of the wait) and nothing is written, so the
	 * run stays "suspended" at the same revision and can be signaled again (handle() replies an error with
	 * details { phase: "signal", path }). The snapshot of the run is checked against the pipe first, so a run
	 * suspended by a pipe of another structure is refused the same way: nothing is written and it stays
	 * "suspended". The wait is looked up in the snapshot as checked (migrated, when a migration runs), so a
	 * renamed wait answers to its new path and to its token, and to its old path (the one in record.waits)
	 * while the migrated snapshot keeps that token.
	 * @throws EsteiraError "conflict" (no such run or token, the run is not suspended, or another worker took
	 * it first), "snapshot-mismatch" with reason "signal" (the checked snapshot does not wait at that path or token) or with
	 * another reason (the pipe cannot resume the snapshot of the run; failureOf phase "snapshot"), or what
	 * validate threw.
	 */
	signal(target: SignalTarget, payload: unknown): Promise<RunRecord>;
	/**
	 * Resumes a failed run from its last snapshot (or starts it again from its input), as the same run. Also
	 * takes a "running" run whose worker died: if that worker is alive after all, its next checkpoint loses.
	 * The snapshot is checked against the pipe before the run is claimed.
	 * @throws EsteiraError "conflict" when the run is missing, has another status, or another worker took it;
	 * "snapshot-mismatch" when the pipe cannot resume the snapshot of the run (nothing is written).
	 */
	retry(runId: string): Promise<RunRecord>;
	/**
	 * Compensates a suspended or failed run (pipe.cancel of its last snapshot) and marks it "cancelled". The
	 * snapshot is checked against the pipe before the run is claimed.
	 * @throws EsteiraError "conflict" when the run is missing, has another status, or another worker took it;
	 * "snapshot-mismatch" when the pipe cannot resume the snapshot of the run (nothing is written).
	 */
	cancel(runId: string): Promise<RunRecord>;
	/**
	 * Delivers a due job of the Scheduler. "deadline": cancels the run if it is still suspended at a wait whose
	 * deadline has passed; "wake": resumes a run suspended at a sleep whose time has come (with no signal: the
	 * sleeps that are due complete, the other waits suspend again with their tokens); "retry": retries a failed run; "resume": takes over a "running" run. A job that no
	 * longer applies does nothing; resolves the run as it is now (undefined when it does not exist). A run
	 * that another worker took first ("conflict"), or that no version of the pipe can resume
	 * ("snapshot-mismatch": the cancel or retry is refused before the claim), is left as it is and resolved,
	 * so that one such job does not stop a scheduler that delivers its due jobs one after another; the job can
	 * be delivered again once a version or a migration that takes the run is deployed.
	 * @throws what else cancel or retry threw (such as what a migration threw).
	 */
	fire(job: Job): Promise<RunRecord | undefined>;
	/** The run with this id, or undefined. */
	get(runId: string): Promise<RunRecord | undefined>;
	/** A page of runs, filtered by pipe and status. */
	list(query?: RunQuery): Promise<RunPage>;
	/** The recorded events of a run, skipping the first `after` (empty without an EventStore). */
	history(runId: string, after?: number): Promise<RunEvent[]>;
	/** Calls listener with each event as it is recorded, for runs matching filter; returns the function that stops it. */
	subscribe(
		filter: EventFilter,
		listener: (event: RunEvent) => void,
	): () => void;
	/** Starts a run (with the key as idempotencyKey) for each start the trigger asks for; returns the function that stops it. */
	connect(trigger: Trigger): () => void;
	/** Applies a Command and gives its Reply; never rejects (a failure is a reply of type "error"). The server side of a Transport. */
	handle(command: Command): Promise<Reply>;
}

const conflict = (
	reason: "missing" | "status",
	runId: string,
	status?: RunStatus,
) =>
	new EsteiraError(
		"conflict",
		status === undefined ? { reason, runId } : { reason, runId, status },
	);

/**
 * Creates a durable engine over the given ports. The library implements no store, queue or timer: give it
 * your own (or the in-memory references of @esteira/core/testing). Runs execute with compensate: false: a failed run
 * stays "error", to be retried (engine.retry) or compensated (engine.cancel). The version of the pipe a run
 * goes on with is written in RunRecord.version when it is claimed.
 * @throws TypeError when a pipe is not a pipe of esteira, or a list of versions is empty, mixes pipes of
 * different names or has a version twice.
 * @example
 * const engine = createEngine({ pipes: { refunds }, store, events, scheduler });
 * const run = await engine.start("refunds", { orderId: "o1" }, { idempotencyKey: "order-o1" });
 * if (run.status === "suspended") {
 *   // later, from a webhook or a UI:
 *   await engine.signal({ token: run.waits[0].token }, { approved: true, by: "ana" });
 * }
 * // when a job of your scheduler is due, the host delivers it:
 * await engine.fire(job);
 * @see README "Durable runs (ports)"
 */
export function createEngine(options: EngineOptions): Engine {
	const { store, events } = options;
	const pipes = pipeTable(options.pipes);
	const listeners = new Set<{
		filter: EventFilter;
		listener: (event: RunEvent) => void;
	}>();
	const deps: Deps = {
		store,
		events,
		scheduler: options.scheduler,
		clock: options.clock ?? systemClock,
		capture: options.capture,
		publish(event, pipe) {
			for (const { filter, listener } of listeners) {
				if (filter.runId !== undefined && filter.runId !== event.runId)
					continue;
				if (filter.pipe !== undefined && filter.pipe !== pipe) continue;
				try {
					listener(event);
				} catch {
					// A listener that throws is ignored, as an observer is.
				}
			}
		},
	};

	const load = async (runId: string, accepts: readonly RunStatus[]) => {
		const record = await store.get(runId);
		if (!record) throw conflict("missing", runId);
		if (!accepts.includes(record.status))
			throw conflict("status", runId, record.status);
		return record;
	};

	/** A "wake" job: resumes a suspended run with no signal (its due sleeps complete, the rest suspends again). */
	const wake = async (runId: string): Promise<RunRecord> => {
		const record = await load(runId, ["suspended"]);
		const resolved = resolveRun(pipes, record);
		const { pipe, snapshot } = resolved;
		const claimed = await claim(deps, record, {
			status: "running",
			...claimOf(record, resolved),
		});
		return runTurn(deps, claimed, pipe, (o) =>
			snapshot ? pipe.resume(snapshot, o) : pipe.run(record.input, o),
		);
	};

	const engine: Engine = {
		async start(name, input, start = {}) {
			const { current: pipe, version } = versionsNamed(pipes, name);
			const now = deps.clock.now();
			const record: RunRecord = {
				runId: start.runId ?? crypto.randomUUID(),
				pipe: name,
				version,
				status: "running",
				input,
				waits: [],
				revision: 0,
				createdAt: now,
				updatedAt: now,
			};
			if (start.idempotencyKey !== undefined)
				record.idempotencyKey = start.idempotencyKey;
			const created = await store.create(record);
			if (!created.created) return created.record;
			return runTurn(deps, record, pipe, (o) => pipe.run(input, o));
		},

		async signal(target, payload) {
			// Admitted before the claim: a refused payload rejects here and the record is not written.
			const { record, pipe, version, snapshot, signals } = await admitSignal(
				store,
				pipes,
				target,
				payload,
			);
			// The claimed record keeps its waits (migrated, with their tokens), so that the turn schedules
			// deadlines only for new ones.
			const claimed = await claim(deps, record, {
				status: "running",
				...claimOf(record, { pipe, version, snapshot }),
			});
			return runTurn(deps, claimed, pipe, (o) =>
				pipe.resume(snapshot, { ...o, signals }),
			);
		},

		async retry(runId) {
			const record = await load(runId, ["error", "running"]);
			// Resolved before the claim: a snapshot no version can resume leaves the record as it is.
			const resolved = resolveRun(pipes, record);
			const { pipe, snapshot } = resolved;
			const claimed = await claim(deps, record, {
				status: "running",
				error: undefined,
				...claimOf(record, resolved),
			});
			const { input } = record;
			return runTurn(deps, claimed, pipe, (o) =>
				snapshot ? pipe.resume(snapshot, o) : pipe.run(input, o),
			);
		},

		async cancel(runId) {
			const record = await load(runId, ["suspended", "error"]);
			const resolved = resolveRun(pipes, record);
			// The claimed snapshot is the migrated one: pipe.cancel does not migrate it again.
			const claimed = await claim(deps, record, {
				status: "running",
				...claimOf(record, resolved),
			});
			return cancelTurn(deps, claimed, record, resolved.pipe);
		},

		async fire(job) {
			const record = await store.get(job.runId);
			if (!record || !applies(job, record, deps.clock.now())) return record;
			try {
				if (job.reason === "wake") return await wake(job.runId);
				return job.reason === "deadline"
					? await engine.cancel(job.runId)
					: await engine.retry(job.runId);
			} catch (error) {
				// Refused before the claim, or lost to another worker: the record is as the store has it.
				if (
					error instanceof EsteiraError &&
					(error.code === "conflict" || error.code === "snapshot-mismatch")
				)
					return store.get(job.runId);
				throw error;
			}
		},

		get: (runId) => store.get(runId),
		list: (query = {}) => store.list(query),
		history: async (runId, after) => (events ? events.read(runId, after) : []),

		subscribe(filter, listener) {
			const entry = { filter, listener };
			listeners.add(entry);
			return () => {
				listeners.delete(entry);
			};
		},

		connect(trigger) {
			return trigger.subscribe(async (pipe, input, key) => {
				await engine.start(
					pipe,
					input,
					key === undefined ? {} : { idempotencyKey: key },
				);
			});
		},

		handle: (command) => handleCommand(engine, pipes, command),
	};
	return Object.freeze(engine);
}

/** Whether a due job still applies to the run as it is now. */
function applies(job: Job, record: RunRecord, now: number): boolean {
	switch (job.reason) {
		case "deadline":
			return (
				record.status === "suspended" &&
				record.waits.some((w) => w.deadline !== undefined && w.deadline <= now)
			);
		case "wake":
			return (
				record.status === "suspended" &&
				record.waits.some((w) => w.until !== undefined && w.until <= now)
			);
		case "retry":
			return record.status === "error";
		case "resume":
			return record.status === "running";
	}
}
