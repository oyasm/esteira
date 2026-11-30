import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import type { CompiledNode, CompiledPipe } from "../domain/node";
import type { PipeEvent } from "../types";
import type { Sink } from "./hooks";
import { analyze, createFrame, resolveNode } from "./state";

function recordingSink() {
	const events: PipeEvent[] = [];
	const sink: Sink = {
		emit(event) {
			events.push(event);
		},
	};
	return { sink, events };
}

/** The compiled node at path; fails the test when there is none. */
function nodeAt(pipe: CompiledPipe, path: string): CompiledNode {
	const node = pipe.byPath.get(path);
	if (node === undefined) throw new Error(`no node at "${path}"`);
	return node;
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
		const original = nodeAt(c, "inner/b");
		const swapped = resolveNode(f, original);
		expect(swapped).not.toBe(original);
		expect(swapped).toMatchObject({ kind: "step", fn });
		expect(swapped.path).toBe("inner/b");
		expect(swapped.name).toBe("b");
		const other = nodeAt(c, "a");
		expect(resolveNode(f, other)).toBe(other);
	});
});
