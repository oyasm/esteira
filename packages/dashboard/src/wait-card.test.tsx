import { afterEach, describe, expect, test } from "bun:test";
import { button, cleanup, click, render } from "./test-support";
import { WaitCard } from "./wait-card";

afterEach(cleanup);

describe("WaitCard", () => {
	test("a sleep shows when it wakes up and Wake now sends a signal", async () => {
		const sent: unknown[] = [];
		const root = await render(
			<WaitCard
				wait={{ path: "nap", token: "t1", until: 0 }}
				approvePayload={{ approved: true }}
				rejectPayload={{ approved: false }}
				busy={false}
				answer={(wait, payload) => sent.push([wait.path, payload])}
			/>,
		);
		expect(root.textContent).toContain("Sleeps until 1970-01-01T00:00:00.000Z");
		expect(root.textContent).not.toContain("Approve");
		await click(button(root, "Wake now"));
		expect(sent).toEqual([["nap", null]]);
	});
});
