/**
 * Calls into user code of a node (a function, from, selector, predicate or the gate): a throw is marked
 * where it started, and a thenable is admitted by the driver and its rejection marked. Layer: exec.
 */

import type { FailurePhase } from "../domain/errors";
import type { CompiledNode, NodeFn, WhenNode } from "../domain/node";
import { newContext } from "./context";
import type { Driver } from "./driver";
import { fail } from "./failure";
import { presetWhen } from "./restore";
import type { Scope } from "./scope";
import type { Frame, Level } from "./state";
import { chain, isThenable, type Maybe } from "./util";

/** The predicate of a when, unless resume kept its decision. */
export function decideWhen(
	d: Driver,
	f: Frame,
	node: WhenNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<boolean> {
	if (presetWhen(f, scope, node)) return true;
	return chain(
		invoke(d, f, node.predicate, node, level, scope, attempt, "choice"),
		Boolean,
	);
}

/**
 * Calls a user function of a node with the state and a fresh ctx. The same as callUser, written out so that
 * the call of every node does not allocate a closure.
 */
export function invoke(
	d: Driver,
	f: Frame,
	fn: NodeFn,
	node: CompiledNode,
	level: Level,
	scope: Scope,
	attempt: number,
	phase: FailurePhase,
): Maybe<unknown> {
	let value: unknown;
	try {
		value = fn(level.state, newContext(f, node, attempt, scope.signal, level));
	} catch (error) {
		throw fail(f, error, node, attempt, phase, scope);
	}
	return admit(d, f, node, attempt, phase, scope, value);
}

/** Calls user code: a throw is marked where it started, and a thenable goes to the driver. */
export function callUser(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	attempt: number,
	phase: FailurePhase,
	scope: Scope,
	call: () => unknown,
): Maybe<unknown> {
	let value: unknown;
	try {
		value = call();
	} catch (error) {
		throw fail(f, error, node, attempt, phase, scope);
	}
	return admit(d, f, node, attempt, phase, scope, value);
}

/** What user code returned: a plain value as it is, a thenable through the driver with its rejection marked. */
function admit(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	attempt: number,
	phase: FailurePhase,
	scope: Scope,
	value: unknown,
): Maybe<unknown> {
	if (!isThenable(value)) return value;
	d.admitThenable(f, value, node, attempt, phase, scope);
	return Promise.resolve(value).then(undefined, (error) => {
		throw fail(f, error, node, attempt, phase, scope);
	});
}
