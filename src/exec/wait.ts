/**
 * The work of a wait. With a signal for its path (resume resolved tokens to paths), its output is the payload,
 * already passed through validate by resume (persist/signals.ts), before any step ran. Without one, it
 * records itself in Frame.suspended (the token, data and deadline the snapshot kept when the run resumed and
 * the wait is still pending; else a new token, its data and the deadline from now) and throws a
 * WaitSuspension, so it ends "suspended". Layer: exec.
 */
import type { WaitNode } from "../domain/node";
import type { SuspendedWait } from "../domain/snapshot";
import { invoke } from "./call";
import type { Driver } from "./driver";
import type { Runners } from "./kinds";
import type { Scope } from "./scope";
import type { Frame, Level } from "./state";
import { WaitSuspension } from "./suspension";
import { chain, type Maybe, newRunId } from "./util";

/** Records the wait as suspended and stops its branch. */
function suspend(f: Frame, node: WaitNode, wait: SuspendedWait): never {
	f.suspended ??= new Map();
	f.suspended.set(node.path, wait);
	throw new WaitSuspension();
}

/** A wait suspended for the first time: a new token, its data, and its deadline counted from now. */
function newWait(f: Frame, node: WaitNode, data: unknown): SuspendedWait {
	const wait: { token: string; data?: unknown; deadline?: number } = {
		token: newRunId(),
	};
	if (data !== undefined) wait.data = data;
	if (node.deadline !== undefined)
		wait.deadline = f.clock.now() + node.deadline;
	return wait;
}

/** The time a sleep wakes up, from its declaration: a time of the run clock (a Date is read as its time). */
function wakeTime(
	d: Driver,
	f: Frame,
	node: WaitNode,
	wake: NonNullable<WaitNode["wake"]>,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<number> {
	if ("for" in wake) return f.clock.now() + wake.for;
	return chain(
		invoke(d, f, wake.until, node, level, scope, attempt, "step"),
		(value) => {
			const time = value instanceof Date ? value.getTime() : value;
			if (typeof time !== "number" || !Number.isFinite(time))
				throw new TypeError(
					`esteira: the sleep.until of "${node.path}" must give a time (ms or a Date)`,
				);
			return time;
		},
	);
}

/**
 * One attempt of a sleep: woken by a signal, or by a resume once its time has come, it gives the time it woke
 * up; else it suspends (again with the token and the time the snapshot kept).
 */
function runSleep(
	d: Driver,
	f: Frame,
	node: WaitNode,
	wake: NonNullable<WaitNode["wake"]>,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	const path = node.path;
	const now = f.clock.now();
	if (f.signals?.has(path)) return now;
	const kept = f.waiting?.get(path);
	if (kept) {
		if (kept.until !== undefined && kept.until <= now) return now;
		return suspend(f, node, kept);
	}
	return chain(wakeTime(d, f, node, wake, level, scope, attempt), (until) =>
		suspend(f, node, { token: newRunId(), until }),
	);
}

/** One attempt of a wait: its signal, or the suspension. */
export function runWait(
	_r: Runners,
	d: Driver,
	f: Frame,
	node: WaitNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	if (node.wake) return runSleep(d, f, node, node.wake, level, scope, attempt);
	const path = node.path;
	if (f.signals?.has(path)) return f.signals.get(path);
	const kept = f.waiting?.get(path);
	if (kept) return suspend(f, node, kept);
	if (!node.data) return suspend(f, node, newWait(f, node, undefined));
	return chain(
		invoke(d, f, node.data, node, level, scope, attempt, "step"),
		(data) => suspend(f, node, newWait(f, node, data)),
	);
}
