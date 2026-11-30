import { afterEach, describe, expect, test } from "bun:test";
import { fixture } from "./engine-fixture";
import { RunActions } from "./run-actions";
import {
	button,
	change,
	cleanup,
	click,
	need,
	render,
	waitFor,
} from "./test-support";
import type { JSONSchema } from "./types";

afterEach(cleanup);

const approval: JSONSchema = {
	type: "object",
	required: ["reviewer"],
	properties: {
		reviewer: { type: "string", title: "Reviewer" },
		note: { type: "string" },
	},
};

/** A refund suspended at its approval. */
async function suspended() {
	const ctx = fixture();
	const run = await ctx.engine.start("refund", { orderId: "o-1", amount: 5 });
	await waitFor(
		async () => (await ctx.engine.get(run.runId))?.status === "suspended",
	);
	return { ...ctx, runId: run.runId };
}
const status = async (
	engine: ReturnType<typeof fixture>["engine"],
	runId: string,
) => (await engine.get(runId))?.status;

describe("RunActions", () => {
	test("approves a wait with the form made from its schema", async () => {
		const { engine, transport, runId } = await suspended();
		const root = await render(
			<RunActions transport={transport} runId={runId} schemas={{ approval }} />,
		);
		await waitFor(() => need(root, ".ed-wait"));
		await change(need<HTMLInputElement>(root, 'input[id$="-reviewer"]'), "ana");
		await click(button(root, "Approve"));
		await waitFor(async () => (await status(engine, runId)) === "ok");
		expect((await engine.get(runId))?.output).toBe("refunded 5 for o-1");
	});

	test("asks for the required fields before sending anything", async () => {
		const { engine, transport, runId } = await suspended();
		const root = await render(
			<RunActions transport={transport} runId={runId} schemas={{ approval }} />,
		);
		await waitFor(() => need(root, ".ed-wait"));
		await click(button(root, "Approve"));
		expect(need(root, "[role=alert]").textContent).toBe("Required: reviewer.");
		expect(await status(engine, runId)).toBe("suspended");
	});

	test("without a schema the answer is a JSON textarea, and Reject sends its answer", async () => {
		const { engine, transport, runId } = await suspended();
		const root = await render(
			<RunActions transport={transport} runId={runId} />,
		);
		await waitFor(() => need(root, "textarea"));
		await change(need<HTMLTextAreaElement>(root, "textarea"), "{ nope");
		await click(button(root, "Reject"));
		expect(need(root, "[role=alert]").textContent).toBe(
			"The answer is not valid JSON.",
		);
		await change(
			need<HTMLTextAreaElement>(root, "textarea"),
			'{"approved":false,"reviewer":"bob"}',
		);
		await click(button(root, "Reject"));
		await waitFor(async () => (await status(engine, runId)) === "error");
		expect((await engine.get(runId))?.error?.message).toBe("refused by bob");
	});

	test("shows the refusal of the server", async () => {
		const { transport, runId } = await suspended();
		const root = await render(
			<RunActions transport={transport} runId={runId} />,
		);
		await waitFor(() => need(root, "textarea"));
		await click(button(root, "Approve")); // the default answer has no reviewer
		// A core that refuses the signal keeps the run suspended (the card shows it); an older one fails the run.
		await waitFor(() =>
			expect(
				root.querySelector(".ed-wait [role=alert], .ed-actions .ed-error")
					?.textContent,
			).toContain("reviewer"),
		);
	});

	test("a refused answer shows on its card and keeps the form", async () => {
		const { transport, runId } = await suspended();
		const refusing = {
			...transport,
			request: async (command: Parameters<typeof transport.request>[0]) =>
				command.type === "signal"
					? {
							type: "error" as const,
							error: { name: "TypeError", message: "reviewer is required" },
						}
					: transport.request(command),
		};
		const root = await render(
			<RunActions transport={refusing} runId={runId} schemas={{ approval }} />,
		);
		await waitFor(() => need(root, ".ed-wait"));
		await change(need<HTMLInputElement>(root, 'input[id$="-note"]'), "kept");
		await change(need<HTMLInputElement>(root, 'input[id$="-reviewer"]'), "x");
		await click(button(root, "Approve"));
		await waitFor(() =>
			expect(need(root, ".ed-wait [role=alert]").textContent).toBe(
				"reviewer is required",
			),
		);
		expect(need<HTMLInputElement>(root, 'input[id$="-note"]').value).toBe(
			"kept",
		);
		expect(need(root, ".ed-badge").textContent).toBe("suspended");
	});

	test("retries a failed run and cancels after a confirmation", async () => {
		const { engine, transport } = fixture();
		const run = await engine.start("booking", { trip: "X" });
		await waitFor(async () => (await status(engine, run.runId)) === "error");
		const root = await render(
			<RunActions transport={transport} runId={run.runId} />,
		);
		await waitFor(() => button(root, "Retry"));
		await click(button(root, "Retry"));
		// The request resolves when the retried run stops again (it fails the same way).
		await waitFor(() => expect(button(root, "Retry").disabled).toBe(false));

		await click(button(root, "Cancel run"));
		await click(button(root, "Keep run"));
		expect(await status(engine, run.runId)).toBe("error");
		await click(button(root, "Cancel run"));
		await click(button(root, "Confirm cancel"));
		await waitFor(
			async () => (await status(engine, run.runId)) === "cancelled",
		);
		await waitFor(() =>
			expect(need(root, ".ed-badge").textContent).toBe("cancelled"),
		);
	});
});
