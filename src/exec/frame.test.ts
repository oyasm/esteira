import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError } from "../domain/errors";
import type { CompiledNode, FnStep } from "../domain/node";
import type { PipeEvent } from "../types";
import { manualClock } from "./clock";
import { closeScope, emitEnd, emitSkipped, emitStart } from "./emit";
import { statusOf } from "./failure";
import type { Sink } from "./hooks";
import { childScope } from "./scope";
import { analyze, createFrame, resolveNode } from "./state";
import { isThenable, newRunId } from "./util";

function recordingSink() {
	const events: PipeEvent[] = [];
	const sink: Sink = {
		emit(event) {
			events.push(event);
		},
	};
	return { sink, events };
}

const plain = pipe<number>("plain")(
	{ a: (s) => s.input + 1 },
	{ b: (s) => s.a * 2 },
);
const withCtx = pipe<number>("ctx")(
	{ a: (s) => s.input },
	{ b: (_s, ctx) => ctx.path },
);
const nested = pipe<number>("outer")(
	{ a: (s) => s.input },
	{ inner: { pipe: plain, from: (s) => s.a } },
);

describe("frame", () => {
	test("a frame without hooks takes the fast path and records nothing", () => {
		const f = createFrame(compiledOf(plain), 1, {}, undefined, "async");
		expect(f.fast).toBe(true);
		expect(f.timed).toBe(false);
		expect(f.trail).toBeUndefined();
		expect(f.sink).toBeUndefined();
		expect(f.outputs).toBeUndefined();
		expect(f.active).toBeUndefined();
	});

	test("a sink turns the fast path off and records the trail", () => {
		const { sink } = recordingSink();
		const f = createFrame(compiledOf(plain), 1, {}, { sink }, "async");
		expect(f.fast).toBe(false);
		expect(f.timed).toBe(true);
		expect(Array.isArray(f.trail)).toBe(true);
	});

	test("a checkpoint creates the outputs map; restored and choices turn the fast path off", () => {
		const c = compiledOf(plain);
		expect(
			createFrame(c, 1, {}, { checkpoint: () => {} }, "async").outputs,
		).toBeInstanceOf(Map);
		expect(createFrame(c, 1, {}, { restored: new Map() }, "async").fast).toBe(
			false,
		);
		expect(createFrame(c, 1, {}, { choices: new Map() }, "async").fast).toBe(
			false,
		);
	});

	test("analyze finds functions that declare ctx, once per pipe", () => {
		expect(analyze(compiledOf(withCtx)).usesCtx).toBe(true);
		expect(analyze(compiledOf(plain)).usesCtx).toBe(false);
		expect(analyze(compiledOf(plain))).toBe(analyze(compiledOf(plain)));
		const f = createFrame(compiledOf(withCtx), 1, {}, undefined, "async");
		expect(f.fast).toBe(false);
		expect(f.trail).toEqual([]);
	});

	test("replace with an unknown path throws a TypeError naming it", () => {
		expect(() =>
			createFrame(
				compiledOf(plain),
				1,
				{ replace: { nope: () => 1 } },
				undefined,
				"async",
			),
		).toThrow('unknown path in replace: "nope"');
	});

	test("resolveNode returns the replacement with the path and name of the original", () => {
		const c = compiledOf(nested);
		const fn = () => 5;
		const f = createFrame(
			c,
			1,
			{ replace: { "inner/b": fn } },
			undefined,
			"async",
		);
		const original = c.byPath.get("inner/b") as CompiledNode;
		const swapped = resolveNode(f, original);
		expect(swapped).not.toBe(original);
		expect((swapped as FnStep).fn).toBe(fn);
		expect(swapped.path).toBe("inner/b");
		expect(swapped.name).toBe("b");
		const other = c.byPath.get("a") as CompiledNode;
		expect(resolveNode(f, other)).toBe(other);
	});

	test("statusOf tells timeout, aborted and error apart", () => {
		const node = compiledOf(plain).byPath.get("a") as CompiledNode;
		const live = new AbortController().signal;
		const timeout = (path: string) =>
			new EsteiraError("timeout", { path, timeout: 1 });
		expect(statusOf(timeout("a"), node, live)).toBe("timeout");
		expect(statusOf(timeout("b"), node, live)).toBe("error");
		const other = new EsteiraError("unmatched-case", { path: "a", key: "k" });
		expect(statusOf(other, node, live)).toBe("error");
		expect(statusOf(new Error("x"), node, AbortSignal.abort())).toBe("aborted");
		expect(statusOf(new Error("x"), node, live)).toBe("error");
	});

	test("isThenable", () => {
		expect(isThenable(Promise.resolve())).toBe(true);
		expect(isThenable({ then: () => {} })).toBe(true);
		expect(isThenable(null)).toBe(false);
		expect(isThenable(1)).toBe(false);
		expect(isThenable({ then: 1 })).toBe(false);
	});

	test("newRunId gives distinct ids, with and without crypto.randomUUID", () => {
		const ids = new Set(Array.from({ length: 1000 }, () => newRunId()));
		expect(ids.size).toBe(1000);
		const crypto = globalThis.crypto;
		const saved = crypto.randomUUID;
		Object.defineProperty(crypto, "randomUUID", {
			value: undefined,
			configurable: true,
			writable: true,
		});
		try {
			const fallback = new Set(Array.from({ length: 1000 }, () => newRunId()));
			expect(fallback.size).toBe(1000);
		} finally {
			Object.defineProperty(crypto, "randomUUID", {
				value: saved,
				configurable: true,
				writable: true,
			});
		}
	});

	test("closeScope ends the active nodes inside it as aborted, deepest first, then silences it", () => {
		const { sink, events } = recordingSink();
		const c = compiledOf(nested);
		const clock = manualClock(10);
		const f = createFrame(c, 1, { clock }, { sink }, "async");
		const node = (path: string) => c.byPath.get(path) as CompiledNode;
		const outer = childScope(f.root, f.root.signal);
		const inner = childScope(outer, outer.signal);
		const sibling = childScope(f.root, f.root.signal);
		emitStart(f, outer, node("inner"), 1, {});
		emitStart(f, inner, node("inner/a"), 1, {});
		const kept = emitStart(f, sibling, node("a"), 1, {});
		closeScope(f, outer);
		const ends = events
			.filter((e) => e.type === "node:end")
			.map((e) => e.type === "node:end" && [e.path, e.status]);
		expect(ends).toEqual([
			["inner/a", "aborted"],
			["inner", "aborted"],
		]);
		emitStart(f, inner, node("inner/b"), 1, {});
		emitSkipped(f, outer, node("inner/b"));
		emitEnd(f, outer, node("inner"), undefined, "ok", 1, 10);
		expect(events).toHaveLength(5);
		emitEnd(f, sibling, node("a"), kept, "ok", 1, 10);
		expect(events).toHaveLength(6);
		expect(f.trail?.map((t) => `${t.path} ${t.status}`)).toEqual([
			"inner/a aborted",
			"inner aborted",
			"a ok",
		]);
	});
});
