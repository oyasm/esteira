/**
 * Responsibility: clocks. Every now(), retry delay and timeout of a run goes through options.clock; systemClock is the
 * default. manualClock() moves only when told to, for tests of retry and timeout without real waits.
 */
import type { Clock } from "../types";

/**
 * @internal Default clock: now() is Date.now(). sleep(ms, signal) rejects with signal.reason when the signal aborts
 * (at once if it already is) and clears its timer.
 */
export const systemClock: Clock = Object.freeze({
	now: () => Date.now(),
	sleep(ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			if (signal?.aborted) {
				reject(signal.reason);
				return;
			}
			const onAbort = () => {
				clearTimeout(id);
				reject(signal?.reason);
			};
			const id = setTimeout(
				() => {
					signal?.removeEventListener("abort", onAbort);
					resolve();
				},
				Math.max(0, ms),
			);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	},
});

/** A clock that moves only through advance() and runAll(). */
export interface ManualClock extends Clock {
	/** Moves time forward by ms, firing due sleepers in due order and letting promise chains settle between them. */
	advance(ms: number): Promise<void>;
	/** Fires every pending sleeper in due order, moving now() to each due time. */
	runAll(): Promise<void>;
	/** Number of pending sleepers (not fired and not aborted). */
	readonly pending: number;
}

interface Sleeper {
	readonly due: number;
	readonly resolve: () => void;
}

/** Microtask turns given to promise chains between two timers. */
const SETTLE_TURNS = 200;
const MAX_FIRES = 10_000;

/** Lets pending promise chains run. Only microtasks: works under the fake timers of vitest and jest. */
async function settle(): Promise<void> {
	for (let i = 0; i < SETTLE_TURNS; i++) await undefined;
}

/**
 * A manual clock starting at start (default 0). sleep() waits until advance() or runAll() reaches its due
 * time; sleep(0) also waits for them. Between two timers, advance() and runAll() let promise chains settle
 * using only microtasks (no real timers), so a sleeper created by a fired one within the window fires too.
 */
export function manualClock(start = 0): ManualClock {
	let now = start;
	const sleepers: Sleeper[] = [];

	const insert = (sleeper: Sleeper) => {
		let i = sleepers.length;
		// After every sleeper with the same due time: equal times fire in creation order.
		while (i > 0 && (sleepers[i - 1] as Sleeper).due > sleeper.due) i--;
		sleepers.splice(i, 0, sleeper);
	};
	const fire = async (sleeper: Sleeper) => {
		if (sleeper.due > now) now = sleeper.due;
		sleeper.resolve();
		await settle();
	};

	return {
		now: () => now,
		sleep(ms: number, signal?: AbortSignal): Promise<void> {
			return new Promise<void>((resolve, reject) => {
				if (signal?.aborted) {
					reject(signal.reason);
					return;
				}
				const onAbort = () => {
					const i = sleepers.indexOf(sleeper);
					if (i >= 0) sleepers.splice(i, 1);
					reject(signal?.reason);
				};
				const sleeper: Sleeper = {
					due: now + Math.max(0, Number.isFinite(ms) ? ms : 0),
					resolve: () => {
						signal?.removeEventListener("abort", onAbort);
						resolve();
					},
				};
				insert(sleeper);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		},
		async advance(ms: number): Promise<void> {
			if (!(typeof ms === "number" && ms >= 0 && Number.isFinite(ms))) {
				throw new RangeError("manualClock.advance: ms must be a number >= 0");
			}
			const target = now + ms;
			await settle();
			let fired = 0;
			for (;;) {
				const next = sleepers[0];
				if (!next || next.due > target) break;
				if (++fired > MAX_FIRES) throw tooMany("advance");
				sleepers.shift();
				await fire(next);
			}
			now = target;
			await settle();
		},
		async runAll(): Promise<void> {
			await settle();
			let fired = 0;
			for (;;) {
				const next = sleepers.shift();
				if (!next) break;
				if (++fired > MAX_FIRES) throw tooMany("runAll");
				await fire(next);
			}
		},
		get pending() {
			return sleepers.length;
		},
	};
}

function tooMany(method: string): Error {
	return new Error(
		`manualClock.${method}: more than ${MAX_FIRES} timers fired; is a retry looping?`,
	);
}
