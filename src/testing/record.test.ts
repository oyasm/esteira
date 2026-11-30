import { describe, expect, test } from "bun:test";
import type { PipeEvent } from "../types";
import { recordEvents } from "./record";

const at = 0;
const start: PipeEvent = {
	type: "run:start",
	runId: "r",
	pipe: "p",
	mode: "async",
	resumed: false,
	at,
};
const nodeStart: PipeEvent = {
	type: "node:start",
	runId: "r",
	path: "a",
	name: "a",
	kind: "step",
	attempt: 1,
	at,
};
const end: PipeEvent = {
	type: "run:end",
	runId: "r",
	pipe: "p",
	status: "ok",
	duration: 1,
	at,
};

describe("recordEvents", () => {
	test("records events in order", () => {
		const rec = recordEvents();
		rec(start);
		rec(nodeStart);
		rec(end);
		expect(rec.events).toEqual([start, nodeStart, end]);
	});

	test("of narrows by type", () => {
		const rec = recordEvents();
		rec(start);
		rec(nodeStart);
		rec(end);
		const starts = rec.of("node:start");
		expect(starts).toEqual([nodeStart]);
		expect(starts[0]?.name).toBe("a");
		expect(rec.of("node:choice")).toEqual([]);
	});

	test("clear empties the same array", () => {
		const rec = recordEvents();
		const events = rec.events;
		rec(start);
		rec.clear();
		expect(rec.events).toBe(events);
		expect(events.length).toBe(0);
	});
});
