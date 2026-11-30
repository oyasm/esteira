import { afterEach, describe, expect, test } from "bun:test";
import { fixture, fixtureWithoutEvents } from "./engine-fixture";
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
		// run:end may reach the history one pull after the last node:end
		await waitFor(() => expect(text(root)).toContain("refund ok"));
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

describe("RunTree without an EventStore", () => {
	test("draws a suspended run from the trail of its snapshot, with a notice", async () => {
		const { engine, transport } = fixtureWithoutEvents();
		const run = await engine.start("refund", { orderId: "o-1", amount: 5 });
		await waitFor(
			async () => (await engine.get(run.runId))?.status === "suspended",
		);
		const root = await render(
			<RunTree transport={transport} runId={run.runId} />,
		);
		await waitFor(() => expect(statusOf(root, "approval")).toBe("suspended"));
		expect(statusOf(root, "load")).toBe("ok");
		expect(statusOf(root, "pay")).toBe("pending");
		expect(text(root)).toContain("refund suspended");
		expect(need(root, "[data-notice=no-history]").textContent).toContain(
			"no EventStore",
		);
	});

	test("follows the record: after the signal the tree is the finished run", async () => {
		const { engine, transport } = fixtureWithoutEvents();
		const run = await engine.start("refund", { orderId: "o-1", amount: 5 });
		await waitFor(
			async () => (await engine.get(run.runId))?.status === "suspended",
		);
		const root = await render(
			<RunTree transport={transport} runId={run.runId} />,
		);
		await waitFor(() => expect(statusOf(root, "approval")).toBe("suspended"));
		await engine.signal(
			{ runId: run.runId, path: "approval" },
			{ approved: true, reviewer: "ana" },
		);
		await waitFor(() => expect(text(root)).toContain("refund ok"));
	});
});

describe("RunTree errors", () => {
	test("shows a failed description instead of loading forever", async () => {
		const { engine, transport } = fixture();
		const run = await engine.start("refund", { orderId: "o-1", amount: 5 });
		const refusing = {
			...transport,
			request: async (command: Parameters<typeof transport.request>[0]) =>
				command.type === "describe"
					? {
							type: "error" as const,
							error: { name: "Error", message: "no such pipe" },
						}
					: transport.request(command),
		};
		const root = await render(
			<RunTree transport={refusing} runId={run.runId} />,
		);
		await waitFor(() =>
			expect(need(root, "[role=alert]").textContent).toBe("no such pipe"),
		);
		expect(text(root)).not.toContain("Loading");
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
