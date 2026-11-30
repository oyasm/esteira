import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import type { CompiledNode } from "../domain/node";
import type { PipeEvent } from "../types";
import { manualClock } from "./clock";
import { closeScope, emitEnd, emitSkipped, emitStart } from "./emit";
import type { Sink } from "./hooks";
import { childScope } from "./scope";
import { createFrame } from "./state";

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
const nested = pipe<number>("outer")(
	{ a: (s) => s.input },
	{ inner: { pipe: plain, from: (s) => s.a } },
);

describe("emit", () => {
	test("closeScope ends the active nodes inside it as aborted, deepest first, then silences it", () => {
		const { sink, events } = recordingSink();
		const c = compiledOf(nested);
		const clock = manualClock(10);
		const f = createFrame(c, 1, { clock }, { sink }, "async");
		const node = (path: string): CompiledNode => {
			const found = c.byPath.get(path);
			if (found === undefined) throw new Error(`no node at "${path}"`);
			return found;
		};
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
