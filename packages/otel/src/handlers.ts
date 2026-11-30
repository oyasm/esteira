/** The handler of each event type: turns the events of a run into spans, by run state. Layer: otel */

import type { PipeEvent } from "@esteira/core";
import { type Tracer, trace } from "@opentelemetry/api";
import {
	ESTEIRA_TRACER_NAME,
	endFailed,
	endRun,
	endSettled,
	errorName,
	openNode,
	restoredSpan,
	undoSpan,
} from "./spans";
import { collectKinds, type RunState } from "./state";

type Of<T extends PipeEvent["type"]> = Extract<PipeEvent, { type: T }>;

/** What a handler needs: the runs known and the tracer (resolved when used, so a late provider is honored). */
export interface Ctx {
	runs: Map<string, RunState>;
	tracer: () => Tracer;
}

type Handlers = {
	[T in Exclude<PipeEvent["type"], "run:start">]: (
		ctx: Ctx,
		event: Of<T>,
		state: RunState,
	) => void;
};

/** The tracer given, else the one of the global provider. */
export const tracerOf = (tracer?: Tracer) => (): Tracer =>
	tracer ?? trace.getTracer(ESTEIRA_TRACER_NAME);

function onRunStart(ctx: Ctx, event: Of<"run:start">): void {
	if (ctx.runs.has(event.runId)) return; // A resume of a run still known continues it.
	const kinds = new Map<string, string>();
	if (event.description) collectKinds(event.description, kinds);
	const root = ctx.tracer().startSpan(`pipe ${event.pipe}`, {
		attributes: {
			"esteira.pipe": event.pipe,
			"esteira.run_id": event.runId,
			"esteira.resumed": event.resumed,
		},
	});
	ctx.runs.set(event.runId, {
		pipe: event.pipe,
		root,
		open: new Map(),
		choices: new Map(),
		kinds,
	});
}

function onNodeStart(ctx: Ctx, event: Of<"node:start">, state: RunState): void {
	const span =
		state.open.get(event.path) ?? openNode(ctx.tracer(), state, event);
	span.setAttribute("esteira.attempt", event.attempt);
	const choice = state.choices.get(event.path);
	if (choice !== undefined) {
		span.setAttribute("esteira.choice", choice);
		state.choices.delete(event.path);
	}
}

function onNodeEnd(ctx: Ctx, event: Of<"node:end">, state: RunState): void {
	const choice = state.choices.get(event.path);
	state.choices.delete(event.path);
	let span = state.open.get(event.path);
	state.open.delete(event.path);
	if (!span) {
		// Skipped nodes make no span; a restored node makes one of zero length.
		if (event.status !== "restored") return;
		span = restoredSpan(ctx.tracer(), state, event.path);
	}
	if (choice !== undefined) span.setAttribute("esteira.choice", choice);
	if (event.status === "error" || event.status === "timeout")
		endFailed(span, event.status, event.attempt, event.error);
	else endSettled(span, event.status, event.attempt, event.error);
}

function onRunEnd(ctx: Ctx, event: Of<"run:end">, state: RunState): void {
	ctx.runs.delete(event.runId);
	for (const span of state.open.values())
		endSettled(span, "aborted", undefined, undefined);
	state.open.clear();
	endRun(state, event);
}

const handlers: Handlers = {
	"node:start": onNodeStart,
	"node:retry": (_ctx, event, state) => {
		state.open.get(event.path)?.addEvent("retry", {
			"esteira.attempt": event.attempt,
			"esteira.delay": event.delay,
			"esteira.error.name": errorName(event.error),
		});
	},
	"node:items": (_ctx, event, state) => {
		state.open.get(event.path)?.setAttribute("esteira.items", event.count);
	},
	"node:choice": (_ctx, event, state) => {
		const span = state.open.get(event.path);
		if (span) span.setAttribute("esteira.choice", event.choice);
		else state.choices.set(event.path, event.choice);
	},
	// The node span has ended: the undo gets a span of its own under the run.
	"node:undo": (ctx, event, state) => undoSpan(ctx.tracer(), state, event),
	"node:end": onNodeEnd,
	"run:end": onRunEnd,
};

/** Dispatches an event to its handler; events of a run never started (no run:start seen) are ignored. */
export function handle(ctx: Ctx, event: PipeEvent): void {
	if (event.type === "run:start") {
		onRunStart(ctx, event);
		return;
	}
	const state = ctx.runs.get(event.runId);
	if (!state) return;
	// The table is keyed by the type of the event, which TypeScript cannot correlate with its handler.
	const handler = handlers[event.type] as (
		ctx: Ctx,
		event: PipeEvent,
		state: RunState,
	) => void;
	handler(ctx, event, state);
}
