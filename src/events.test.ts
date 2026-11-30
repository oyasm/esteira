import { describe, expect, test } from "bun:test";
import { compiledOf } from "./declare/pipe";
import "./events";
import "./run";
import "./run-sync";
import { pipe } from "./declare/pipe";
import type { CompiledNode } from "./domain/node";
import { createSink } from "./events";
import { runtime } from "./runtime";
import { recordEvents } from "./testing/record";
import type { PipeEvent } from "./types";

const runStart: PipeEvent = {
	type: "run:start",
	runId: "r",
	pipe: "p",
	mode: "async",
	resumed: false,
	at: 0,
};
const nodeStart: PipeEvent = {
	type: "node:start",
	runId: "r",
	path: "a",
	name: "a",
	kind: "step",
	attempt: 1,
	at: 0,
};
const nodeEnd: PipeEvent = {
	type: "node:end",
	runId: "r",
	path: "a",
	status: "ok",
	attempt: 1,
	duration: 1,
	at: 1,
};

const secret = pipe<{ card: string }, string>("secret")(
	{ masked: (s) => s.input.card.slice(-4) },
	{ out: (s) => `ok ${s.masked}` },
);

describe("createSink", () => {
	test("returns undefined without observers", () => {
		expect(createSink(undefined, true)).toBeUndefined();
		expect(createSink([], true)).toBeUndefined();
	});

	test("installs createSink in runtime", () => {
		expect(runtime.createSink).toBe(createSink);
	});

	test("dispatches every event to every observer in order", () => {
		const seen: string[] = [];
		const sink = createSink(
			[(e) => seen.push(`a:${e.type}`), (e) => seen.push(`b:${e.type}`)],
			undefined,
		);
		sink?.emit(runStart);
		sink?.emit(nodeStart, { input: 1 });
		expect(seen).toEqual([
			"a:run:start",
			"b:run:start",
			"a:node:start",
			"b:node:start",
		]);
	});

	test("an observer that throws does not stop other observers", () => {
		const rec = recordEvents();
		const sink = createSink(
			[
				() => {
					throw new Error("boom");
				},
				rec,
			],
			undefined,
		);
		sink?.emit(runStart);
		expect(rec.events).toHaveLength(1);
	});

	test("an observer that throws does not break the run", async () => {
		const out = await secret.run(
			{ card: "4111111111111111" },
			{
				observers: [
					() => {
						throw new Error("boom");
					},
				],
			},
		);
		expect(out).toBe("ok 1111");
	});

	test("an observer returning a rejected promise causes no unhandled rejection", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const rejecting = (() =>
				Promise.reject(new Error("late"))) as unknown as () => void;
			await secret.run({ card: "1234" }, { observers: [rejecting] });
			await new Promise((resolve) => setTimeout(resolve, 10));
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
		expect(unhandled).toEqual([]);
	});

	test("event without captured value is dispatched as the same object", () => {
		const rec = recordEvents();
		const sink = createSink([rec], undefined);
		sink?.emit(nodeStart, { input: 1 });
		sink?.emit(nodeEnd, { output: 2 });
		expect(rec.events[0]).toBe(nodeStart);
		expect(rec.events[1]).toBe(nodeEnd);
	});
});

describe("capture", () => {
	test("capture off: no event carries input or output", async () => {
		const rec = recordEvents();
		await secret.run({ card: "4111" }, { observers: [rec] });
		for (const event of rec.events) {
			expect("input" in event).toBe(false);
			expect("output" in event).toBe(false);
		}
	});

	test("capture true: node:start has input and node:end has output, unredacted", async () => {
		const rec = recordEvents();
		await secret.run({ card: "4111" }, { observers: [rec], capture: true });
		const start = rec.of("node:start").find((e) => e.path === "masked");
		const end = rec.of("node:end").find((e) => e.path === "masked");
		expect(start?.input).toEqual({ input: { card: "4111" } });
		expect(end?.output).toBe("4111");
	});

	test("capture {}: behaves like true", async () => {
		const rec = recordEvents();
		await secret.run({ card: "4111" }, { observers: [rec], capture: {} });
		expect(rec.of("node:end").find((e) => e.path === "out")?.output).toBe(
			"ok 4111",
		);
	});

	test("capture with redact: values pass through redact with path and side", async () => {
		// README: Observing a run
		const rec = recordEvents();
		const calls: string[] = [];
		await secret.run(
			{ card: "4111" },
			{
				observers: [rec],
				capture: {
					redact: (value, info) => {
						calls.push(`${info.path}:${info.side}`);
						return info.side === "input" ? "[input]" : value;
					},
				},
			},
		);
		expect(calls).toEqual([
			"masked:input",
			"masked:output",
			"out:input",
			"out:output",
		]);
		expect(rec.of("node:start").map((e) => e.input)).toEqual([
			"[input]",
			"[input]",
		]);
		expect(rec.of("node:end").map((e) => e.output)).toEqual([
			"4111",
			"ok 4111",
		]);
	});

	test("step capture false wins over run capture", async () => {
		const p = pipe<number, number>("p")(
			{ hidden: { run: (s) => s.input + 1, capture: false } },
			{ shown: (s) => s.hidden * 2 },
		);
		const rec = recordEvents();
		await p.run(1, { observers: [rec], capture: true });
		const hidden = rec.events.filter((e) => "path" in e && e.path === "hidden");
		expect(hidden.length).toBeGreaterThan(0);
		for (const e of hidden) {
			expect("input" in e || "output" in e).toBe(false);
		}
		expect(rec.of("node:end").find((e) => e.path === "shown")?.output).toBe(4);
	});

	test("step capture false also hides descendants of a nested pipe", async () => {
		const sub = pipe<number, number>("sub")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a + 1 },
		);
		const p = pipe<number, number>("p")(
			{ nested: { run: { pipe: sub, from: (s) => s.input }, capture: false } },
			{ after: (s) => s.nested },
		);
		const rec = recordEvents();
		await p.run(1, { observers: [rec], capture: true });
		const inner = rec.events.filter(
			(e) => "path" in e && e.path.startsWith("nested"),
		);
		expect(inner.map((e) => ("path" in e ? e.path : ""))).toContain("nested/a");
		for (const e of inner) expect("input" in e || "output" in e).toBe(false);
		expect(rec.of("node:end").find((e) => e.path === "after")?.output).toBe(3);
	});

	test("step redact replaces run redact for the node and its descendants", async () => {
		const sub = pipe<number, number>("sub")({ a: (s) => s.input + 1 });
		const p = pipe<number, number>("p")(
			{
				nested: {
					run: { pipe: sub, from: (s) => s.input },
					capture: (_value, info) => `step:${info.path}`,
				},
			},
			{ after: (s) => s.nested },
		);
		const rec = recordEvents();
		await p.run(1, {
			observers: [rec],
			capture: { redact: (_v, info) => `run:${info.path}` },
		});
		const outputs = Object.fromEntries(
			rec.of("node:end").map((e) => [e.path, e.output]),
		);
		expect(outputs).toEqual({
			"nested/a": "step:nested/a",
			nested: "step:nested",
			after: "run:after",
		});
	});

	test("redact that throws drops the value and keeps the run", async () => {
		const rec = recordEvents();
		const out = await secret.run(
			{ card: "4111" },
			{
				observers: [rec],
				capture: {
					redact: () => {
						throw new Error("redact failed");
					},
				},
			},
		);
		expect(out).toBe("ok 4111");
		for (const e of rec.events) {
			expect("input" in e || "output" in e).toBe(false);
		}
	});

	test("output undefined is kept as a captured value", async () => {
		const p = pipe<number, undefined>("p")({ nothing: () => undefined });
		const rec = recordEvents();
		await p.run(1, { observers: [rec], capture: true });
		const end = rec.of("node:end")[0];
		expect(end && "output" in end).toBe(true);
		expect(end?.output).toBeUndefined();
	});

	test("run:end, node:retry and node:choice never carry values", async () => {
		let calls = 0;
		const p = pipe<string, string>("p")({
			pick: {
				strategy: (s) => s.input,
				cases: {
					a: {
						run: () => {
							calls++;
							if (calls < 2) throw new Error("again");
							return "A";
						},
						retry: { times: 1 },
					},
				},
				otherwise: () => "other",
			},
		});
		const rec = recordEvents();
		await p.run("a", { observers: [rec], capture: true });
		const quiet = rec.events.filter(
			(e) =>
				e.type === "run:end" ||
				e.type === "node:retry" ||
				e.type === "node:choice",
		);
		expect(quiet.map((e) => e.type).sort()).toEqual([
			"node:choice",
			"node:retry",
			"run:end",
		]);
		for (const e of quiet) {
			expect("input" in e || "output" in e).toBe(false);
		}
	});

	test("the sink uses the step policy of a node it is given directly", () => {
		const node = { options: { capture: false } } as unknown as CompiledNode;
		const rec = recordEvents();
		const sink = createSink([rec], true);
		sink?.emit(nodeStart, { input: 1 }, node);
		sink?.emit(nodeEnd, { output: 2 }, node);
		expect(rec.events[0]).toBe(nodeStart);
		expect(rec.events[1]).toBe(nodeEnd);
	});
});

describe("run:start", () => {
	test("run:start carries the pipe description when the pipe is given", async () => {
		const rec = recordEvents();
		await secret.run({ card: "1" }, { observers: [rec] });
		await secret.run({ card: "2" }, { observers: [rec] });
		const starts = rec.of("run:start");
		expect(starts[0]?.description).toEqual(secret.describe());
		expect(starts[1]?.description).toBe(starts[0]?.description);
	});

	test("without the pipe, run:start goes as it came", () => {
		const rec = recordEvents();
		createSink([rec], undefined)?.emit(runStart);
		expect(rec.events[0]).toBe(runStart);
	});

	test("the description belongs to the compiled pipe", () => {
		const rec = recordEvents();
		createSink([rec], undefined, compiledOf(secret))?.emit(runStart);
		expect(rec.of("run:start")[0]?.description?.name).toBe("secret");
	});
});

describe("sync", () => {
	test("sync pipe: same event types and paths as the async twin", async () => {
		const asyncPipe = pipe<number, number>("twin")(
			{ a: (s) => s.input + 1 },
			{ parallel: { b: (s) => s.a * 2, c: (s) => s.a * 3 } },
			{ d: { when: (s) => s.b > 100, then: (s) => s.b } },
			{
				e: {
					strategy: (s) => (s.c > 3 ? "big" : "small"),
					cases: { big: (s) => s.c, small: () => 0 },
				},
			},
		);
		const syncPipe = pipe.sync<number, number>("twin")(
			{ a: (s) => s.input + 1 },
			{ parallel: { b: (s) => s.a * 2, c: (s) => s.a * 3 } },
			{ d: { when: (s) => s.b > 100, then: (s) => s.b } },
			{
				e: {
					strategy: (s) => (s.c > 3 ? "big" : "small"),
					cases: { big: (s) => s.c, small: () => 0 },
				},
			},
		);
		const a = recordEvents();
		const s = recordEvents();
		await asyncPipe.run(1, { observers: [a] });
		syncPipe.run(1, { observers: [s] });
		const shape = (e: PipeEvent) =>
			[e.type, "path" in e ? e.path : "", "status" in e ? e.status : ""].join(
				" ",
			);
		// Same events; only the order inside the parallel stage differs (sync runs branches in order).
		expect(s.events.map(shape).sort()).toEqual(a.events.map(shape).sort());
		const outside = (e: PipeEvent) => !("path" in e) || !/^[bc]$/.test(e.path);
		expect(s.events.filter(outside).map(shape)).toEqual(
			a.events.filter(outside).map(shape),
		);
		expect(s.of("run:start")[0]?.mode).toBe("sync");
	});
});
