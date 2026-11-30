/** Public API of @esteira/otel: the observer and the tracing options that turn runs into spans. Layer: otel */

import type { Observer, RunOptions } from "@esteira/core";
import { context, type Tracer, trace } from "@opentelemetry/api";
import { handle, tracerOf } from "./handlers";
import type { RunState } from "./state";

export { ESTEIRA_TRACER_NAME } from "./spans";

/**
 * An observer that turns runs into spans: one for the run (a child of the active span, so it nests in an
 * HTTP span when a context manager is registered) and one per node, each with its parent span set
 * explicitly. Unchosen strategy cases and skipped nodes make no span; restored nodes make zero-length ones.
 * The undos of a failed run, or of pipe.cancel (which runs under a resumed run span), get a span each.
 *
 * Spans carry `esteira.*` attributes and never a value: no input, output, captured value or error message,
 * even with `capture` on. The only thing taken from an error is its name.
 *
 * ```ts
 * pipe.run(input, { observers: [otelObserver()] });
 * ```
 *
 * It does not make the node span active while the step runs; use {@link otelTracing} for that.
 */
export function otelObserver(tracer?: Tracer): Observer {
	return otelTracing(tracer).observers[0];
}

/**
 * The options that make a run traced: the observer of {@link otelObserver} plus an `around` hook that makes the
 * span of each node the ACTIVE span while the node runs, so a span created inside a step (by your code or an
 * instrumented library) is a child of the node span. Needs a context manager registered with OpenTelemetry.
 *
 * ```ts
 * pipe.run(input, otelTracing());
 * ```
 */
export function otelTracing(tracer?: Tracer): {
	observers: [Observer];
	around: NonNullable<RunOptions<unknown>["around"]>;
} {
	const runs = new Map<string, RunState>();
	const ctx = { runs, tracer: tracerOf(tracer) };
	const observer: Observer = (event) => {
		try {
			handle(ctx, event);
		} catch {
			// An observer never breaks the run.
		}
	};
	const around = (
		node: { runId: string; path: string },
		next: () => unknown,
	) => {
		const span = runs.get(node.runId)?.open.get(node.path);
		if (span === undefined) return next();
		return context.with(trace.setSpan(context.active(), span), next);
	};
	return { observers: [observer], around };
}
