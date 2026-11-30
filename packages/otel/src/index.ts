import {
	context,
	type Span,
	SpanStatusCode,
	type Tracer,
	trace,
} from "@opentelemetry/api";
import type { Observer, PipeEvent, RunOptions } from "esteira";
import type { Description } from "esteira/observe";

/** The instrumentation scope of the default tracer. */
export const ESTEIRA_TRACER_NAME = "esteira-otel";

interface RunState {
	pipe: string;
	root: Span;
	/** Spans of the nodes that started and have not ended, by path. */
	open: Map<string, Span>;
	/** Choices that arrived before the node:start of their node, by path. */
	choices: Map<string, string>;
	/** Kind of each node by path, from the description of the pipe (restored nodes carry no kind). */
	kinds: Map<string, string>;
}

/** The template of a path inside map items ("items/~3/x" -> "items/~/x"), as the description has it. */
const template = (path: string): string =>
	path.replace(/(^|\/)~\d+(?=$|[/:])/g, "$1~");

function collectKinds(node: Description, into: Map<string, string>): void {
	if (!into.has(node.path)) into.set(node.path, node.kind);
	for (const child of node.children) collectKinds(child, into);
}

/**
 * The name of an error and nothing else: never a message, a stack or a value. A failure of the library
 * (EsteiraError) also gives its code, "EsteiraError:timeout", since its name alone says nothing.
 */
function errorName(error: unknown): string {
	if (!(error instanceof Error)) return typeof error;
	const code = (error as { code?: unknown }).code;
	return error.name === "EsteiraError" && typeof code === "string"
		? `${error.name}:${code}`
		: error.name;
}

/** The last segment of a path and the path of its parent ("" for a root level node). */
function split(path: string): { parent: string; sep: string; key: string } {
	const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf(":"));
	if (cut < 0) return { parent: "", sep: "", key: path };
	return {
		parent: path.slice(0, cut),
		sep: path.charAt(cut),
		key: path.slice(cut + 1),
	};
}

/**
 * The span a node hangs from: the open parallel group of its level that lists it, else the span of
 * the node that contains it (the nested pipe, the strategy), else the nearest open ancestor, else the run.
 */
function parentOf(state: RunState, path: string): Span {
	const { parent, sep, key } = split(path);
	if (sep !== ":") {
		const prefix = parent === "" ? "" : `${parent}/`;
		for (const [open, span] of state.open) {
			if (!open.startsWith(prefix)) continue;
			const rest = open.slice(prefix.length);
			if (
				rest.startsWith("(") &&
				rest.endsWith(")") &&
				!rest.includes("/") &&
				rest.slice(1, -1).split("+").includes(key)
			) {
				return span;
			}
		}
	}
	for (let at = parent; at !== ""; at = split(at).parent) {
		const found = state.open.get(at);
		if (found) return found;
	}
	return state.root;
}

function openNode(
	tracer: Tracer,
	state: RunState,
	event: Extract<PipeEvent, { type: "node:start" }>,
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

function finish(
	span: Span,
	status: string,
	attempt: number | undefined,
	error: unknown,
	hasError: boolean,
): void {
	span.setAttribute("esteira.outcome", status);
	if (attempt !== undefined) span.setAttribute("esteira.attempt", attempt);
	if (hasError) span.setAttribute("esteira.error.name", errorName(error));
	// Success leaves the status unset, as OpenTelemetry asks of libraries.
	if (status === "error" || status === "timeout") {
		span.setStatus({
			code: SpanStatusCode.ERROR,
			...(hasError ? { message: errorName(error) } : {}),
		});
	}
	span.end();
}

/**
 * An observer that turns runs into spans: one for the run (a child of the active span, so it nests in an
 * HTTP span when a context manager is registered) and one per node, each with its parent span set
 * explicitly. Unchosen strategy cases and skipped nodes make no span; restored nodes make zero-length ones.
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
	const tracerOf = () => tracer ?? trace.getTracer(ESTEIRA_TRACER_NAME);

	const handle = (event: PipeEvent): void => {
		if (event.type === "run:start") {
			if (runs.has(event.runId)) return; // A resume of a run still known continues it.
			const kinds = new Map<string, string>();
			if (event.description) collectKinds(event.description, kinds);
			const root = tracerOf().startSpan(`pipe ${event.pipe}`, {
				attributes: {
					"esteira.pipe": event.pipe,
					"esteira.run_id": event.runId,
					"esteira.resumed": event.resumed,
				},
			});
			runs.set(event.runId, {
				pipe: event.pipe,
				root,
				open: new Map(),
				choices: new Map(),
				kinds,
			});
			return;
		}
		const state = runs.get(event.runId);
		if (!state) return;
		switch (event.type) {
			case "node:start": {
				const known = state.open.get(event.path);
				const span = known ?? openNode(tracerOf(), state, event);
				span.setAttribute("esteira.attempt", event.attempt);
				const choice = state.choices.get(event.path);
				if (choice !== undefined) {
					span.setAttribute("esteira.choice", choice);
					state.choices.delete(event.path);
				}
				return;
			}
			case "node:retry": {
				state.open.get(event.path)?.addEvent("retry", {
					"esteira.attempt": event.attempt,
					"esteira.delay": event.delay,
					"esteira.error.name": errorName(event.error),
				});
				return;
			}
			case "node:items": {
				state.open.get(event.path)?.setAttribute("esteira.items", event.count);
				return;
			}
			case "node:choice": {
				const span = state.open.get(event.path);
				if (span) span.setAttribute("esteira.choice", event.choice);
				else state.choices.set(event.path, event.choice);
				return;
			}
			case "node:end": {
				const choice = state.choices.get(event.path);
				state.choices.delete(event.path);
				let span = state.open.get(event.path);
				state.open.delete(event.path);
				if (!span) {
					// Skipped nodes make no span; a restored node makes one of zero length.
					if (event.status !== "restored") return;
					const kind =
						state.kinds.get(event.path) ??
						state.kinds.get(template(event.path));
					span = tracerOf().startSpan(
						`${kind ?? "node"} ${event.path}`,
						{
							attributes: {
								"esteira.pipe": state.pipe,
								"esteira.path": event.path,
								...(kind === undefined ? {} : { "esteira.kind": kind }),
							},
						},
						trace.setSpan(context.active(), parentOf(state, event.path)),
					);
				}
				if (choice !== undefined) span.setAttribute("esteira.choice", choice);
				const failed = event.status === "error" || event.status === "timeout";
				finish(
					span,
					event.status,
					event.attempt,
					event.error,
					failed || event.error !== undefined,
				);
				return;
			}
			case "node:undo": {
				// The node span has ended: the undo gets a span of its own under the run, with the outcome.
				const span = tracerOf().startSpan(
					`undo ${event.path}`,
					{
						attributes: {
							"esteira.pipe": state.pipe,
							"esteira.path": event.path,
							"esteira.undo": true,
						},
					},
					trace.setSpan(context.active(), state.root),
				);
				const failed = event.status === "error";
				span.setAttribute("esteira.outcome", failed ? "error" : "undone");
				if (failed) {
					span.setAttribute("esteira.error.name", errorName(event.error));
					span.setStatus({
						code: SpanStatusCode.ERROR,
						message: errorName(event.error),
					});
				}
				span.end();
				return;
			}
			case "run:end": {
				runs.delete(event.runId);
				for (const span of state.open.values())
					finish(span, "aborted", undefined, undefined, false);
				state.open.clear();
				const failed = event.status === "error";
				state.root.setAttribute("esteira.outcome", event.status);
				if (failed || event.error !== undefined)
					state.root.setAttribute("esteira.error.name", errorName(event.error));
				if (failed) {
					state.root.setStatus({
						code: SpanStatusCode.ERROR,
						message: errorName(event.error),
					});
				}
				state.root.end();
				return;
			}
		}
	};

	const observer: Observer = (event) => {
		try {
			handle(event);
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
