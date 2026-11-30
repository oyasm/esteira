/**
 * RunOptions.around: wraps each attempt of a node so a host can hold its own context (a trace span, a
 * transaction) open while the node runs. Errors thrown by the hook itself are marked as errors of the
 * node; errors that come out of next() are already marked where they started and pass untouched.
 * Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import type { Driver } from "./driver";
import { fail } from "./failure";
import type { Attempt } from "./policy";
import type { Scope } from "./scope";
import type { Frame, Level } from "./state";
import { isThenable, type Maybe } from "./util";

/**
 * The attempt wrapped by the around hook of the run, or the attempt itself without one. next() may be
 * called once: a second call throws TypeError. Not calling it is allowed: the hook short-circuits the node
 * and its return value becomes the output.
 */
export function withAround(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	level: Level,
	attempt: Attempt,
): Attempt {
	const around = f.around;
	if (around === undefined) return attempt;
	return (n, scope) => {
		const guarded = guardNext(() => attempt(n, scope));
		const own = (error: unknown): unknown =>
			guarded.raised(error) ? error : fail(f, error, node, n, "step", scope);
		const info = {
			path: node.path,
			name: node.name,
			kind: node.kind,
			pipe: level.pipe,
			runId: f.runId,
			attempt: n,
		};
		return callHook(d, f, node, n, scope, own, () =>
			around(info, guarded.next),
		);
	};
}

interface GuardedNext {
	readonly next: () => unknown;
	/** True for an error that came out of next() (already marked where it started). */
	raised(error: unknown): boolean;
}

/** next() for one attempt: runs it at most once and remembers the error it raised. */
function guardNext(run: () => unknown): GuardedNext {
	let called = false;
	let inner: { error: unknown } | undefined;
	const next = (): unknown => {
		if (called) throw new TypeError("esteira: around called next() twice");
		called = true;
		try {
			const out = run();
			return isThenable(out)
				? Promise.resolve(out).then(undefined, (error) => {
						inner = { error };
						throw error;
					})
				: out;
		} catch (error) {
			inner = { error };
			throw error;
		}
	};
	return {
		next,
		raised: (error) => inner !== undefined && Object.is(inner.error, error),
	};
}

function callHook(
	d: Driver,
	f: Frame,
	node: CompiledNode,
	attempt: number,
	scope: Scope,
	mark: (error: unknown) => unknown,
	call: () => unknown,
): Maybe<unknown> {
	let value: unknown;
	try {
		value = call();
	} catch (error) {
		throw mark(error);
	}
	if (!isThenable(value)) return value;
	d.admitThenable(f, value, node, attempt, "step", scope);
	return Promise.resolve(value).then(undefined, (error) => {
		throw mark(error);
	});
}
