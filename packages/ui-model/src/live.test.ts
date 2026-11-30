import { expect, test } from "bun:test";
import { type PipeEvent, pipe } from "@esteira/core";
import { applyEvent, createRunView, monitor } from "@esteira/core/observe";
import { liveTree } from "./live";

const flow = pipe<{ n: number }>("flow")(
	{ a: (s) => s.input.n + 1 },
	{ parallel: { b: (s) => s.a * 2, c: (s) => s.a * 3 } },
);

async function record(): Promise<PipeEvent[]> {
	const events: PipeEvent[] = [];
	await flow.run(
		{ n: 1 },
		{ runId: "r1", observers: [(event) => events.push(event)] },
	);
	return events;
}

test("the tree is the one the monitor keeps, at every point of the stream", async () => {
	const events = await record();
	for (const upto of [1, 4, events.length]) {
		const watch = monitor();
		for (const event of events.slice(0, upto)) watch(event);
		expect(liveTree(flow.describe(), events.slice(0, upto))).toEqual(
			watch.get("r1") ?? createRunView(flow.describe()),
		);
	}
});

test("with no event the tree is the description, pending", () => {
	const view = liveTree(flow.describe(), []);
	expect(view.root.children.map((c) => [c.name, c.status])).toEqual([
		["a", "pending"],
		["(b+c)", "pending"],
	]);
});

test("a stream folds one event at a time too", async () => {
	const events = await record();
	let view = createRunView(flow.describe());
	for (const event of events) view = applyEvent(view, event);
	expect(view).toEqual(liveTree(flow.describe(), events));
	expect(view.status).toBe("ok");
});
