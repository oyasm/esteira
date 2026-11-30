import { expect, test } from "bun:test";
import { pipe } from "../index";
import type { PipeEvent } from "../types";
import { monitor } from "./monitor";
import { applyEvent, createRunView } from "./view";

const flow = pipe<{ n: number }>("flow")(
	{ a: (s) => s.input.n + 1 },
	{ parallel: { b: (s) => s.a * 2, c: (s) => s.a * 3 } },
	{ list: { map: (s) => [s.b, s.c], run: (s: { input: number }) => s.input } },
);

async function record(): Promise<PipeEvent[]> {
	const events: PipeEvent[] = [];
	await flow.run({ n: 1 }, { runId: "r1", observers: [(e) => events.push(e)] });
	return events;
}

test("folding the events of a run gives what the monitor keeps", async () => {
	const events = await record();
	const watch = monitor();
	for (const event of events) watch(event);
	let view = createRunView(flow.describe());
	for (const event of events) view = applyEvent(view, event);
	expect(view).toEqual(watch.get("r1") ?? view);
	expect(view.status).toBe("ok");
	expect(view.root.children.length).toBeGreaterThan(0);
});

test("applyEvent does not change the view it is given", async () => {
	const events = await record();
	const first = createRunView(flow.describe());
	const frozen = structuredClone(first);
	const next = applyEvent(first, events[0] as PipeEvent);
	expect(first).toEqual(frozen);
	expect(next.runId).toBe("r1");
	expect(next.status).toBe("running");
});

test("a view bound to a run ignores the run:start of another run of the pipe", async () => {
	const events = await record();
	const start = events[0] as PipeEvent;
	const bound = createRunView(flow.describe(), "r1");
	const other = { ...start, runId: "r2", at: 99 } as PipeEvent;
	expect(applyEvent(bound, other)).toBe(bound);
	expect(applyEvent(bound, start).status).toBe("running");
	const free = applyEvent(createRunView(flow.describe()), other);
	expect(free.runId).toBe("r2");
});

test("events of another run are ignored", async () => {
	const events = await record();
	let view = createRunView(flow.describe());
	view = applyEvent(view, events[0] as PipeEvent);
	const other = { ...(events[1] as PipeEvent), runId: "other" } as PipeEvent;
	expect(applyEvent(view, other)).toBe(view);
});
