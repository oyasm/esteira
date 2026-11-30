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

/** The attempt wrapped by the around hook of the run, or the attempt itself without one. */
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
		let inner: { error: unknown } | undefined;
		const next = (): unknown => {
			try {
				const out = attempt(n, scope);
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
		const own = (error: unknown): unknown =>
			inner !== undefined && Object.is(inner.error, error)
				? error
				: fail(f, error, node, n, "step", scope);
		return callHook(d, f, node, n, scope, own, () =>
			around(
				{
					path: node.path,
					name: node.name,
					kind: node.kind,
					pipe: level.pipe,
					runId: f.runId,
					attempt: n,
				},
				next,
			),
		);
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
