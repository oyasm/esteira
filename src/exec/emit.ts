/**
 * Events and trail of a run: node:start, node:end (once per node), node:choice, node:retry, node:items,
 * run:start and run:end, and the trail entry recorded with each node:end. Closing a scope lives here because it ends
 * the active nodes inside it. Every emitter is a no-op without a trail (no sink, gate, checkpoint or ctx).
 * Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import type { NodeStatus, TrailEntry } from "../types";
import type { Sink } from "./hooks";
import { isClosed, isWithin, type Scope } from "./scope";
import type { Active, Frame } from "./state";

function record(
	f: Frame,
	node: CompiledNode,
	status: NodeStatus,
	attempts: number,
	duration: number,
	choice?: string,
): void {
	if (!f.trail) return;
	const entry: TrailEntry = { path: node.path, status, duration, attempts };
	if (choice !== undefined) entry.choice = choice;
	f.trail.push(entry);
}

/** node:start of an attempt. Returns the token of the active node (only with a trail). */
export function emitStart(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	attempt: number,
	input: unknown,
): object | undefined {
	if (!f.active || isClosed(scope)) return undefined;
	const at = f.clock.now();
	const token = {};
	f.active.set(token, { node, scope, start: at, attempt });
	f.sink?.emit(
		{
			type: "node:start",
			runId: f.runId,
			path: node.path,
			name: node.name,
			kind: node.kind,
			attempt,
			at,
		},
		{ input },
		node,
	);
	return token;
}

/** Forgets an active node without ending it (a failed attempt that will be retried). */
export function dropActive(f: Frame, token: object | undefined): void {
	if (token) f.active?.delete(token);
}

/** The one node:end of a node, with its final attempt and the duration since its first attempt. */
export function emitEnd(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	token: object | undefined,
	status: NodeStatus,
	attempt: number,
	start: number,
	output?: unknown,
	error?: unknown,
): void {
	if (!f.active) return;
	if (token) f.active.delete(token);
	const choice = f.chosen?.get(node.path);
	if (choice !== undefined) f.chosen?.delete(node.path);
	if (isClosed(scope)) return;
	const at = f.clock.now();
	record(f, node, status, attempt, at - start, choice);
	if (!f.sink) return;
	const event: Extract<Parameters<Sink["emit"]>[0], { type: "node:end" }> = {
		type: "node:end",
		runId: f.runId,
		path: node.path,
		status,
		attempt,
		duration: at - start,
		at,
	};
	if (status === "error" || status === "timeout" || status === "aborted")
		event.error = error;
	f.sink.emit(event, status === "ok" ? { output } : undefined, node);
}

/** node:end "skipped" without node:start: an unchosen case or a branch that never started. */
export function emitSkipped(f: Frame, scope: Scope, node: CompiledNode): void {
	emitInstant(f, scope, node, "skipped", undefined);
}

/** node:end "restored" without node:start. */
export function emitRestored(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	output: unknown,
): void {
	emitInstant(f, scope, node, "restored", { output });
}

/** A node:end without node:start, attempt 0 and duration 0. */
function emitInstant(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	status: "skipped" | "restored",
	values: { output: unknown } | undefined,
): void {
	if (!f.active || isClosed(scope)) return;
	record(f, node, status, 0, 0);
	f.sink?.emit(
		{
			type: "node:end",
			runId: f.runId,
			path: node.path,
			status,
			attempt: 0,
			duration: 0,
			at: f.clock.now(),
		},
		values,
		node,
	);
}

export function emitChoice(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	choice: string,
): void {
	if (!f.active || isClosed(scope)) return;
	f.chosen?.set(node.path, choice);
	f.sink?.emit(
		{
			type: "node:choice",
			runId: f.runId,
			path: node.path,
			choice,
			at: f.clock.now(),
		},
		undefined,
		node,
	);
}

/** node:items: a map has its list of count items. */
export function emitItems(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	count: number,
): void {
	if (!f.sink || isClosed(scope)) return;
	f.sink.emit(
		{
			type: "node:items",
			runId: f.runId,
			path: node.path,
			count,
			at: f.clock.now(),
		},
		undefined,
		node,
	);
}

export function emitRetry(
	f: Frame,
	scope: Scope,
	node: CompiledNode,
	attempt: number,
	delay: number,
	error: unknown,
): void {
	if (!f.sink || isClosed(scope)) return;
	f.sink.emit(
		{
			type: "node:retry",
			runId: f.runId,
			path: node.path,
			attempt,
			delay,
			error,
			at: f.clock.now(),
		},
		undefined,
		node,
	);
}

export function emitRunStart(f: Frame): void {
	f.sink?.emit({
		type: "run:start",
		runId: f.runId,
		pipe: f.pipe.name,
		mode: f.mode,
		resumed: f.resumed,
		at: f.clock.now(),
	});
}

export function emitRunEnd(
	f: Frame,
	status: "ok" | "error" | "aborted" | "suspended",
	start: number,
	error?: unknown,
): void {
	if (!f.sink) return;
	const at = f.clock.now();
	f.sink.emit(
		status === "ok" || status === "suspended"
			? {
					type: "run:end",
					runId: f.runId,
					pipe: f.pipe.name,
					status,
					duration: at - start,
					at,
				}
			: {
					type: "run:end",
					runId: f.runId,
					pipe: f.pipe.name,
					status,
					duration: at - start,
					error,
					at,
				},
	);
}

/**
 * Closes a scope: its active nodes (and those of inner scopes) end "aborted", deepest first, and nothing
 * more from the scope is emitted, recorded or marked.
 */
export function closeScope(f: Frame, scope: Scope): void {
	if (scope.closed) return;
	scope.closed = true;
	if (!f.active) return;
	const ending: [object, Active][] = [];
	for (const entry of f.active)
		if (isWithin(entry[1].scope, scope)) ending.push(entry);
	const at = f.clock.now();
	for (const [token, active] of ending.reverse()) {
		f.active.delete(token);
		record(f, active.node, "aborted", active.attempt, at - active.start);
		f.sink?.emit(
			{
				type: "node:end",
				runId: f.runId,
				path: active.node.path,
				status: "aborted",
				attempt: active.attempt,
				duration: at - active.start,
				at,
			},
			undefined,
			active.node,
		);
	}
}
