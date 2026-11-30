/**
 * The ctx handed to user functions: a fresh one per call, or one per level rewritten before each call on
 * the fast path. Layer: exec.
 */
import type { CompiledNode } from "../domain/node";
import type { Context } from "../types";
import { EMPTY_TRAIL, type Frame, type Level } from "./state";

/** A fresh context for a call, frozen: user code cannot change what the next function will see. */
export function newContext(
	f: Frame,
	node: CompiledNode,
	attempt: number,
	signal: AbortSignal,
	level: Level,
): Context<unknown> {
	const ctx: Context<unknown> = {
		signal,
		attempt,
		path: node.path,
		runId: f.runId,
		pipe: level.pipe,
		parent: level.parent,
		trail: f.trail ?? EMPTY_TRAIL,
	};
	if (level.index !== undefined) ctx.index = level.index;
	return Object.freeze(ctx);
}

/**
 * The ctx of the fast path: one per level, rewritten before each call. Only given to functions that do
 * not declare the ctx parameter; it is valid during the call.
 */
export function levelContext(
	f: Frame,
	node: CompiledNode,
	signal: AbortSignal,
	level: Level,
): Context<unknown> {
	let ctx = level.ctx;
	if (!ctx) {
		ctx = {
			signal,
			attempt: 1,
			path: node.path,
			get runId() {
				return f.runId;
			},
			pipe: level.pipe,
			parent: level.parent,
			trail: f.trail ?? EMPTY_TRAIL,
		};
		if (level.index !== undefined) ctx.index = level.index;
		level.ctx = ctx;
	}
	ctx.path = node.path;
	ctx.attempt = 1;
	ctx.signal = signal;
	return ctx;
}
