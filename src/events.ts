/**
 * Events of a run: the sink the executors emit into. The executor always passes raw values; the sink
 * decides what an event carries (capture and redact), adds the pipe description to run:start, and
 * dispatches each event to every observer so that an observer that throws (or rejects) never breaks the
 * run nor the other observers. Installs runtime.createSink when imported.
 */
import {
	type CompiledNode,
	type CompiledPipe,
	type Description,
	optionsOf,
} from "./domain/node";
import { ancestorPaths } from "./domain/path";
import { type AnyRunOptions, install, type Sink } from "./runtime";
import type { Observer, PipeEvent, Redact } from "./types";

/** The run:start event as observers receive it: with the description of the pipe when the sink knows it. */
export type RunStartEvent = Extract<PipeEvent, { type: "run:start" }> & {
	description?: Description;
};

const identity: Redact = (value) => value;
const noop = (): void => {};

const descriptions = new WeakMap<CompiledPipe, Description>();

/** describe() of a compiled pipe, computed once per pipe. */
function describeOf(pipe: CompiledPipe): Description {
	let found = descriptions.get(pipe);
	if (!found) {
		found = pipe.describe();
		descriptions.set(pipe, found);
	}
	return found;
}

/**
 * The capture policy a node declares, if any. A when and a step that only wraps a target (`{ run: pipe }`)
 * may carry it on the target, which emits no events of its own.
 */
function captureOf(node: CompiledNode | undefined): false | Redact | undefined {
	for (let at = node; at !== undefined; ) {
		const capture = optionsOf(at)?.capture;
		if (capture !== undefined) return capture;
		at =
			at.kind === "when" || (at.kind === "step" && !at.fn)
				? at.target
				: undefined;
	}
	return undefined;
}

/**
 * The input of a node is the live state of its pipe level, which later steps keep filling: the event gets
 * a shallow copy, so it shows what the node received. Step outputs are not copied.
 */
function stateCopy(value: unknown): unknown {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? { ...(value as Record<string, unknown>) }
		: value;
}

function dispatch(observers: readonly Observer[], event: PipeEvent): void {
	for (const observer of observers) {
		try {
			const result: unknown = observer(event);
			if (
				typeof result === "object" &&
				result !== null &&
				typeof (result as { then?: unknown }).then === "function"
			) {
				(result as PromiseLike<unknown>).then(undefined, noop);
			}
		} catch {
			// An observer never breaks the run nor the other observers.
		}
	}
}

/**
 * The sink of one run, or undefined without observers (then the executor builds no events at all).
 *
 * - Values: no event carries an input or an output unless capture is on for the run (`true` or
 *   `{ redact? }`). Then node:start carries `input` (a shallow copy of the state the node received)
 *   and node:end `output` (by reference), after redact.
 * - A step's own `capture` wins over the run's: `false` hides its values, a function replaces the run's
 *   redact. Both apply to the step's descendants too (a nested pipe, the cases of a strategy).
 * - A redact that throws drops the value (the key is left out) and the run goes on.
 * - run:end, node:retry and node:choice never carry values; `error` passes as it came.
 * - With pipe, run:start carries `description` (pipe.describe(), computed once per pipe).
 */
export function createSink(
	observers: readonly Observer[] | undefined,
	capture: AnyRunOptions["capture"],
	pipe?: CompiledPipe,
): Sink | undefined {
	if (!observers || observers.length === 0) return undefined;
	const list = observers.slice();
	const runRedact: Redact | undefined =
		capture === true
			? identity
			: typeof capture === "object" && capture !== null
				? (capture.redact ?? identity)
				: undefined;
	/** Capture policy of each started path (undefined: seen, no policy of its own). */
	const seen = new Map<string, false | Redact | undefined>();

	const policyAt = (path: string, node: CompiledNode | undefined) => {
		const own = captureOf(node);
		if (own !== undefined) return own;
		for (const ancestor of ancestorPaths(path)) {
			const found = seen.has(ancestor)
				? seen.get(ancestor)
				: captureOf(pipe?.byPath.get(ancestor));
			if (found !== undefined) return found;
		}
		return runRedact;
	};

	const withValue = (
		event: PipeEvent & { path: string },
		side: "input" | "output",
		value: unknown,
		node: CompiledNode | undefined,
	): PipeEvent => {
		const policy = policyAt(event.path, node);
		if (policy === false || policy === undefined) return event;
		try {
			const redacted = policy(value, { path: event.path, side });
			return { ...event, [side]: redacted } as PipeEvent;
		} catch {
			// When in doubt, do not leak: the value is left out.
			return event;
		}
	};

	return {
		emit(event, values, node) {
			let out: PipeEvent = event;
			switch (event.type) {
				case "run:start":
					if (pipe) out = { ...event, description: describeOf(pipe) };
					break;
				case "node:start":
					seen.set(event.path, captureOf(node));
					if (runRedact !== undefined && values && "input" in values)
						out = withValue(event, "input", stateCopy(values.input), node);
					break;
				case "node:end":
					if (runRedact !== undefined && values && "output" in values)
						out = withValue(event, "output", values.output, node);
					break;
			}
			dispatch(list, out);
		},
	};
}

install({ createSink });
