import { afterEach, describe, expect, test } from "bun:test";
import { fakeTransport, record } from "./fake-transport";
import { RunList } from "./run-list";
import {
	button,
	change,
	cleanup,
	click,
	need,
	render,
	settle,
	waitFor,
} from "./test-support";

afterEach(cleanup);

const runs = () => [
	record("r1", "refund", "ok"),
	record("r2", "refund", "suspended"),
	record("r3", "booking", "error"),
	record("r4", "refund", "ok"),
	record("r5", "booking", "running"),
];
const rows = (root: HTMLElement) =>
	[...root.querySelectorAll("tbody tr")].map(
		(tr) => tr.children[0]?.textContent,
	);

describe("RunList", () => {
	test("pages by cursor until the store has no more", async () => {
		const transport = fakeTransport(runs());
		const root = await render(<RunList transport={transport} pageSize={2} />);
		await waitFor(() => expect(rows(root)).toEqual(["r1", "r2"]));
		await click(button(root, "Load more"));
		await waitFor(() => expect(rows(root)).toEqual(["r1", "r2", "r3", "r4"]));
		await click(button(root, "Load more"));
		await waitFor(() => expect(rows(root)).toHaveLength(5));
		expect(
			[...root.querySelectorAll("button")].some(
				(b) => b.textContent === "Load more",
			),
		).toBe(false);
	});

	test("filters by pipe (initial) and by status (the select)", async () => {
		const transport = fakeTransport(runs());
		const root = await render(
			<RunList transport={transport} filters={{ pipe: "refund" }} />,
		);
		await waitFor(() => expect(rows(root)).toEqual(["r1", "r2", "r4"]));
		await change(need<HTMLSelectElement>(root, "select"), "ok");
		await waitFor(() => expect(rows(root)).toEqual(["r1", "r4"]));
		expect(transport.commands.at(-1)).toMatchObject({
			query: { pipe: "refund", status: "ok" },
		});
	});

	test("calls onSelect with the id of the clicked row", async () => {
		const picked: string[] = [];
		const root = await render(
			<RunList
				transport={fakeTransport(runs())}
				onSelect={(id) => picked.push(id)}
			/>,
		);
		await waitFor(() => expect(rows(root)).toHaveLength(5));
		await click(need(root, "tbody tr:nth-child(3)"));
		expect(picked).toEqual(["r3"]);
	});

	test("follows runs that start and end", async () => {
		const transport = fakeTransport([record("r1", "refund", "running")]);
		const root = await render(<RunList transport={transport} />);
		await waitFor(() => expect(rows(root)).toEqual(["r1"]));
		transport.runs = [
			record("r1", "refund", "ok"),
			record("r2", "refund", "running"),
		];
		transport.emit({
			type: "run:end",
			runId: "r1",
			pipe: "refund",
			status: "ok",
			duration: 1,
			at: 1,
		});
		transport.emit({
			type: "run:start",
			runId: "r2",
			pipe: "refund",
			mode: "async",
			resumed: false,
			at: 2,
		});
		await settle();
		expect(rows(root)).toEqual(["r1", "r2"]);
		expect(need(root, "tbody tr .ed-badge").textContent).toBe("ok");
	});

	test("Load more keeps the one live stream", async () => {
		const transport = fakeTransport(runs());
		let subscribes = 0;
		const subscribe = transport.subscribe;
		transport.subscribe = (filter, on) => {
			subscribes++;
			return subscribe(filter, on);
		};
		const root = await render(<RunList transport={transport} pageSize={2} />);
		await waitFor(() => expect(rows(root)).toEqual(["r1", "r2"]));
		await click(button(root, "Load more"));
		await waitFor(() => expect(rows(root)).toHaveLength(4));
		expect(subscribes).toBe(1);
	});

	test("shows the message of a failed request", async () => {
		const transport = fakeTransport([]);
		transport.request = async () => ({
			type: "error",
			error: { name: "FetchError", message: "offline" },
		});
		const root = await render(<RunList transport={transport} />);
		await waitFor(() =>
			expect(need(root, "[role=alert]").textContent).toBe("offline"),
		);
	});
});
