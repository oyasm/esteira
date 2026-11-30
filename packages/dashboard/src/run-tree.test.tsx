import { afterEach, describe, expect, test } from "bun:test";
import { fixture } from "./engine-fixture";
import { RunTimeline } from "./run-timeline";
import { RunTree } from "./run-tree";
import { cleanup, need, render, waitFor } from "./test-support";

afterEach(cleanup);

const text = (root: HTMLElement) => root.textContent ?? "";
const statusOf = (root: HTMLElement, path: string) =>
	need(root, `[data-path="${path}"]`).getAttribute("data-status");

describe("RunTree", () => {
	test("shows the live tree: a suspended wait, then the finished run after the signal", async () => {
		const { engine, transport } = fixture();
		const run = await engine.start("refund", { orderId: "o-1", amount: 5 });
		const root = await render(
			<RunTree transport={transport} runId={run.runId} />,
		);
		await waitFor(() => expect(statusOf(root, "approval")).toBe("suspended"));
		expect(need(root, '[data-path="approval"] .ed-sym').textContent).toBe("⏸");
		expect(need(root, '[data-path="load"] .ed-sym').textContent).toBe("✓");
		expect(statusOf(root, "pay")).toBe("pending");

		await engine.signal(
			{ runId: run.runId, path: "approval" },
			{ approved: true, reviewer: "ana" },
		);
		await waitFor(() => expect(statusOf(root, "pay")).toBe("ok"));
		expect(text(root)).toContain("refund ok");
	});

	test("shows map items as done/total, with one child per item", async () => {
		const { engine, transport } = fixture();
		const run = await engine.start("thumbnails", { images: ["a", "b"] });
		const root = await render(
			<RunTree transport={transport} runId={run.runId} />,
		);
		await waitFor(() => expect(text(root)).toContain("2/2"));
		expect(
			root.querySelectorAll('[data-path^="items/~"]').length,
		).toBeGreaterThanOrEqual(2);
	});

	test("shows the error of a failed node", async () => {
		const { engine, transport } = fixture();
		const run = await engine.start("booking", { trip: "X" });
		const root = await render(
			<RunTree transport={transport} runId={run.runId} />,
		);
		await waitFor(() => expect(statusOf(root, "ship")).toBe("error"));
		expect(need(root, '[data-path="ship"] .ed-error').textContent).toContain(
			"carrier unavailable",
		);
	});

	test("reports an unknown run", async () => {
		const { transport } = fixture();
		const root = await render(<RunTree transport={transport} runId="nope" />);
		await waitFor(() =>
			expect(need(root, "[role=alert]").textContent).toContain("not found"),
		);
	});
});

describe("RunTimeline", () => {
	test("lists the recorded events in order", async () => {
		const { engine, transport } = fixture();
		const run = await engine.start("refund", { orderId: "o-1", amount: 5 });
		const root = await render(
			<RunTimeline transport={transport} runId={run.runId} />,
		);
		await waitFor(() => expect(text(root)).toContain("run:end"));
		const types = [...root.querySelectorAll("li")].map(
			(li) => li.children[1]?.textContent,
		);
		expect(types[0]).toBe("run:start");
		expect(types.at(-1)).toBe("run:end");
		expect(text(root)).toContain("suspended");
	});
});
