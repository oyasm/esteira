/**
 * A Scheduler for tests: it keeps jobs and fires them only when the test says so, with the clock the test
 * chooses. Layer: testing.
 */
import type { Engine } from "../durable/engine";
import type { Job, Scheduler } from "../durable/ports";

/** A Scheduler that is driven by hand: see due and fireDue. */
export type ManualScheduler = Scheduler & {
	/** The jobs scheduled, not cancelled, whose `at` is at or before `now`; asking does not remove them. */
	due(now: number): Job[];
	/**
	 * Fires every due job at the engine, one at a time, in the order scheduled. A job stays after firing, so a
	 * second call delivers it again: the engine must treat the repeat as a no-op.
	 */
	fireDue(engine: Pick<Engine, "fire">, now: number): Promise<void>;
};

/**
 * A scheduler for tests and development (never production: there is no timer and nothing survives the
 * process). Jobs wait until `fireDue(engine, now)`, which may be called again to deliver the same job twice.
 * @example
 * const scheduler = manualScheduler();
 * const engine = createEngine({ pipes, store: memoryStore(), scheduler, clock });
 * await clock.advance(60_000);
 * await scheduler.fireDue(engine, clock.now());
 */
export function manualScheduler(): ManualScheduler {
	const jobs = new Map<string, Job>();
	let next = 0;
	const due = (now: number): Job[] =>
		[...jobs.values()]
			.filter((job) => job.at <= now)
			.map((job) => ({ ...job }));
	return {
		async schedule(job) {
			await undefined;
			next += 1;
			const id = String(next);
			jobs.set(id, { ...job });
			return id;
		},
		async cancel(id) {
			await undefined;
			jobs.delete(id);
		},
		due,
		async fireDue(engine, now) {
			for (const job of due(now)) await engine.fire(job);
		},
	};
}
