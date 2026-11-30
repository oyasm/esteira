import { afterEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import { countingTransport, fixture } from "./engine-fixture";
import { RunActions } from "./run-actions";
import { RunList } from "./run-list";
import { RunTimeline } from "./run-timeline";
import { RunTree } from "./run-tree";
import { click, mount, need, waitFor } from "./test-support";
import type { Transport } from "./types";

/** The example app: the list, and for the selected run its actions, tree and timeline. */
function Page({ transport }: { transport: Transport }) {
	const [runId, setRunId] = useState<string>();
	return (
		<>
			<RunList transport={transport} onSelect={setRunId} />
			{runId && (
				<>
					<RunActions transport={transport} runId={runId} />
					<RunTree transport={transport} runId={runId} />
					<RunTimeline transport={transport} runId={runId} />
				</>
			)}
		</>
	);
}

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
	await unmount?.();
	unmount = undefined;
});

describe("shared live feed", () => {
	test("a list with a selected run opens one stream and reads the run once per change", async () => {
		const { engine, transport: inner } = fixture();
		const { transport, counts } = countingTransport(inner);
		const commands: string[] = [];
		const watched: Transport = {
			request: (command) => {
				commands.push(command.type);
				return transport.request(command);
			},
			subscribe: transport.subscribe,
		};
		const run = await engine.start("refund", { orderId: "o-1", amount: 5 });
		await waitFor(
			async () => (await engine.get(run.runId))?.status === "suspended",
		);
		const mounted = await mount(<Page transport={watched} />);
		unmount = mounted.unmount;
		const root = mounted.container;
		await waitFor(() => need(root, "tbody tr"));
		await click(need(root, "tbody tr"));
		await waitFor(() =>
			need(root, '[data-path="approval"][data-status="suspended"]'),
		);
		await waitFor(() => need(root, ".ed-wait"));
		expect(counts.subscribes).toBeLessThanOrEqual(1);
		expect(commands.filter((type) => type === "describe")).toHaveLength(1);
		await mounted.unmount();
		unmount = undefined;
		await Promise.resolve();
		expect(counts.open).toBe(0);
	});
});
