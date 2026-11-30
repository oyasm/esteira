/**
 * The work of a wait. With a signal for its path (resume resolved tokens to paths), its output is the payload,
 * passed through validate when there is one; what validate throws is the error of the wait. Without one, it
 * records itself in Frame.suspended (the token, data and deadline the snapshot kept when the run resumed and
 * the wait is still pending; else a new token, its data and the deadline from now) and throws a
 * WaitSuspension, so it ends "suspended". Layer: exec.
 */
import type { WaitNode } from "../domain/node";
import type { SuspendedWait } from "../domain/snapshot";
import { callUser, invoke } from "./call";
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
	const path = node.path;
	if (f.signals?.has(path)) {
		const payload = f.signals.get(path);
		const validate = node.validate;
		if (!validate) return payload;
		return callUser(d, f, node, attempt, "step", scope, () =>
			validate(payload),
		);
	}
	const kept = f.waiting?.get(path);
	if (kept) return suspend(f, node, kept);
	if (!node.data) return suspend(f, node, newWait(f, node, undefined));
	return chain(
		invoke(d, f, node.data, node, level, scope, attempt, "step"),
		(data) => suspend(f, node, newWait(f, node, data)),
	);
}
