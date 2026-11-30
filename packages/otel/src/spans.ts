/** Creation and ending of the spans (node, undo, run), carrying attributes and never a value. Layer: otel */

import type { PipeEvent } from "@esteira/core";
import {
	context,
	type Span,
	SpanStatusCode,
	type Tracer,
	trace,
} from "@opentelemetry/api";
import { parentOf, type RunState, template } from "./state";

type Of<T extends PipeEvent["type"]> = Extract<PipeEvent, { type: T }>;

/** The instrumentation scope of the default tracer. */
export const ESTEIRA_TRACER_NAME = "@esteira/otel";

/**
 * The name of an error and nothing else: never a message, a stack or a value. A failure of the library
 * (EsteiraError) also gives its code, "EsteiraError:timeout", since its name alone says nothing.
 */
export function errorName(error: unknown): string {
	if (!(error instanceof Error)) return typeof error;
	const code = (error as { code?: unknown }).code;
	return error.name === "EsteiraError" && typeof code === "string"
		? `${error.name}:${code}`
		: error.name;
}

export function openNode(
	tracer: Tracer,
	state: RunState,
	event: Of<"node:start">,
): Span {
	const span = tracer.startSpan(
		`${event.kind} ${event.path}`,
		{
			attributes: {
				"esteira.pipe": state.pipe,
				"esteira.path": event.path,
				"esteira.kind": event.kind,
			},
		},
		trace.setSpan(context.active(), parentOf(state, event.path)),
	);
	state.open.set(event.path, span);
	return span;
}

/** A zero-length span for a node restored by resume, which never started in this run. */
export function restoredSpan(
	tracer: Tracer,
	state: RunState,
	path: string,
): Span {
	const kind = state.kinds.get(path) ?? state.kinds.get(template(path));
	return tracer.startSpan(
		`${kind ?? "node"} ${path}`,
		{
			attributes: {
				"esteira.pipe": state.pipe,
				"esteira.path": path,
				...(kind === undefined ? {} : { "esteira.kind": kind }),
			},
		},
		trace.setSpan(context.active(), parentOf(state, path)),
	);
}

function markError(span: Span, error: unknown): void {
	span.setAttribute("esteira.error.name", errorName(error));
	span.setStatus({ code: SpanStatusCode.ERROR, message: errorName(error) });
}

/** Ends a span that ended in failure (error or timeout): status ERROR with the error name. */
export function endFailed(
	span: Span,
	status: string,
	attempt: number,
	error: unknown,
): void {
	span.setAttribute("esteira.outcome", status);
	span.setAttribute("esteira.attempt", attempt);
	markError(span, error);
	span.end();
}

/** Ends a span that did not fail; success leaves the status unset, as OpenTelemetry asks of libraries. */
export function endSettled(
	span: Span,
	status: string,
	attempt: number | undefined,
	error: unknown,
): void {
	span.setAttribute("esteira.outcome", status);
	if (attempt !== undefined) span.setAttribute("esteira.attempt", attempt);
	if (error !== undefined)
		span.setAttribute("esteira.error.name", errorName(error));
	span.end();
}

/** The span of an undo, under the run, spanning the time the undo took (it ends when the event arrives). */
export function undoSpan(
	tracer: Tracer,
	state: RunState,
	event: Of<"node:undo">,
): void {
	const span = tracer.startSpan(
		`undo ${event.path}`,
		{
			startTime: Date.now() - event.duration,
			attributes: {
				"esteira.pipe": state.pipe,
				"esteira.path": event.path,
				"esteira.undo": true,
			},
		},
		trace.setSpan(context.active(), state.root),
	);
	if (event.status === "error") {
		span.setAttribute("esteira.outcome", "error");
		markError(span, event.error);
	} else {
		span.setAttribute("esteira.outcome", "undone");
	}
	span.end();
}

/** Ends the root span of a run with its outcome. */
export function endRun(state: RunState, event: Of<"run:end">): void {
	state.root.setAttribute("esteira.outcome", event.status);
	if (event.status === "error") markError(state.root, event.error);
	else if (event.error !== undefined)
		state.root.setAttribute("esteira.error.name", errorName(event.error));
	state.root.end();
}
