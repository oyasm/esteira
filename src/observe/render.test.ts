import { describe, expect, test } from "bun:test";
import { makeCheckout } from "../checkout.fixtures";
import type { Description } from "../domain/node";
import { checkoutDescription, checkoutFailedRun } from "../testing/fixtures";
import type { MonitorNode, RunView } from "./monitor";
import { renderTree } from "./render";

const staticTree = [
	"checkout",
	"├─ user",
	"├─ parallel  concurrency=2",
	"│  ├─ profile [pipe]",
	"│  │  ├─ raw",
	"│  │  └─ profile",
	"│  └─ orders",
	"├─ review [when]",
	"├─ payment [strategy]",
	"│  ├─ pix",
	"│  └─ card [pipe]  retry=3 timeout=2000ms",
	"│     ├─ auth",
	"│     └─ capture",
	"└─ receipt",
].join("\n");

const failedTree = [
	"checkout  ✗ error 1.2s CardDeclined: insufficient funds",
	"├─ user  ✓ ok 12ms",
	"├─ parallel  concurrency=2  ✓ ok 230ms",
	"│  ├─ profile [pipe]  ✓ ok 230ms",
	"│  │  ├─ raw  ✓ ok 180ms",
	"│  │  └─ profile  ✓ ok 50ms",
	"│  └─ orders  ✓ ok 95ms",
	"├─ review [when]  – skipped",
	"├─ payment [strategy]  ✗ error 910ms → card",
	"│  ├─ pix  – skipped",
	"│  └─ card [pipe]  retry=3 timeout=2000ms  ✗ error 905ms attempts=3 CardDeclined: insufficient funds",
	"│     ├─ auth  ✓ ok 100ms",
	"│     └─ capture  ✗ error 200ms CardDeclined: insufficient funds",
	"└─ receipt  · pending",
].join("\n");

function d(
	name: string,
	kind: Description["kind"],
	path: string,
	children: Description[] = [],
	extra: Partial<Description> = {},
): Description {
	return { name, kind, path, mode: "async", ...extra, children };
}

function viewOf(root: Partial<MonitorNode>, status: RunView["status"] = "ok") {
	return {
		runId: "r",
		pipe: "p",
		mode: "async",
		status,
		resumed: false,
		startedAt: 0,
		root: {
			path: "",
			name: "p",
			kind: "pipe",
			mode: "async",
			status,
			attempts: 1,
			children: [],
			...root,
		},
		current: [],
	} satisfies RunView;
}

function leaf(path: string, extra: Partial<MonitorNode> = {}): MonitorNode {
	return {
		path,
		name: path,
		kind: "step",
		mode: "async",
		status: "ok",
		attempts: 1,
		children: [],
		...extra,
	};
}

describe("renderTree", () => {
	test("renders the static checkout tree", () => {
		expect(renderTree(checkoutDescription)).toBe(staticTree);
	});

	test("renders statuses from a run view", () => {
		expect(renderTree(checkoutDescription, checkoutFailedRun)).toBe(failedTree);
	});

	test("integration: renderTree(checkout.describe()) matches the fixture", () => {
		expect(renderTree(makeCheckout().describe())).toBe(staticTree);
	});

	test("merges same-path chains into one line", () => {
		const tree = d("p", "pipe", "", [
			d("a", "when", "a", [
				d("a", "step", "a", [d("inner", "pipe", "a", [d("x", "step", "a/x")])]),
			]),
		]);
		expect(renderTree(tree)).toBe(
			["p", "└─ a [when pipe]", "   └─ x"].join("\n"),
		);
	});

	test("shows policy tags in fixed order", () => {
		const tree = d("p", "pipe", "", [
			d("a", "step", "a", [], { policy: { timeout: 5, retry: 2 } }),
			d("(b+c)", "parallel", "(b+c)", [], { policy: { concurrency: 3 } }),
		]);
		expect(renderTree(tree)).toBe(
			["p", "├─ a  retry=2 timeout=5ms", "└─ parallel  concurrency=3"].join(
				"\n",
			),
		);
	});

	test("shows [sync] on a sync root and [pipe sync] on a sync nested pipe in an async root", () => {
		const syncRoot = d("p", "pipe", "", [d("a", "step", "a")], {});
		syncRoot.mode = "sync";
		for (const child of syncRoot.children) child.mode = "sync";
		expect(renderTree(syncRoot)).toBe(["p [sync]", "└─ a"].join("\n"));

		const nested = d("p", "pipe", "", [
			d("sub", "pipe", "sub", [d("x", "step", "sub/x")], { pipe: "inner" }),
		]);
		for (const child of nested.children) child.mode = "sync";
		expect(renderTree(nested)).toBe(
			["p", "└─ sub [pipe sync]", "   └─ x"].join("\n"),
		);
	});

	test("formats durations", () => {
		const tree = d("p", "pipe", "", [
			d("a", "step", "a"),
			d("b", "step", "b"),
			d("c", "step", "c"),
			d("e", "step", "e"),
		]);
		const run = viewOf({
			children: [
				leaf("a", { duration: 0 }),
				leaf("b", { duration: 999.4 }),
				leaf("c", { duration: 1000 }),
				leaf("e", { duration: 12_345 }),
			],
		});
		expect(renderTree(tree, run)).toBe(
			[
				"p  ✓ ok",
				"├─ a  ✓ ok 0ms",
				"├─ b  ✓ ok 999ms",
				"├─ c  ✓ ok 1.0s",
				"└─ e  ✓ ok 12.3s",
			].join("\n"),
		);
	});

	test("error label: name and message, single line, cut at 80 chars", () => {
		const long = new Error(`first\nsecond ${"x".repeat(100)}`);
		const tree = d("p", "pipe", "", [d("a", "step", "a"), d("b", "step", "b")]);
		const run = viewOf({
			children: [
				leaf("a", { status: "error", error: long }),
				leaf("b", { status: "timeout", error: new Error("") }),
			],
		});
		const lines = renderTree(tree, run).split("\n");
		const label = lines[1]?.split("✗ error ")[1] ?? "";
		expect(label).toHaveLength(80);
		expect(label.endsWith("…")).toBe(true);
		expect(label.startsWith("Error: first second x")).toBe(true);
		expect(lines[2]).toBe("└─ b  ⏱ timeout Error");
	});

	test("non-Error values use String()", () => {
		const tree = d("p", "pipe", "", [d("a", "step", "a")]);
		const run = viewOf({
			children: [leaf("a", { status: "error", error: "boom" })],
		});
		expect(renderTree(tree, run)).toBe(
			["p  ✓ ok", "└─ a  ✗ error boom"].join("\n"),
		);
	});

	test("a node missing from the run renders as pending", () => {
		const tree = d("p", "pipe", "", [d("a", "step", "a")]);
		expect(renderTree(tree, viewOf({}))).toBe(
			["p  ✓ ok", "└─ a  · pending"].join("\n"),
		);
	});

	test("running node shows ▶ running without duration", () => {
		const tree = d("p", "pipe", "", [d("a", "step", "a")]);
		const run = viewOf(
			{ children: [leaf("a", { status: "running", duration: 5 })] },
			"running",
		);
		expect(renderTree(tree, run)).toBe(
			["p  ▶ running", "└─ a  ▶ running"].join("\n"),
		);
	});

	test("restored and aborted nodes", () => {
		const tree = d("p", "pipe", "", [d("a", "step", "a"), d("b", "step", "b")]);
		const run = viewOf({
			children: [
				leaf("a", { status: "restored", duration: 0, attempts: 0 }),
				leaf("b", { status: "aborted", duration: 7 }),
			],
		});
		expect(renderTree(tree, run)).toBe(
			["p  ✓ ok", "├─ a  ↺ restored 0ms", "└─ b  ⊘ aborted 7ms"].join("\n"),
		);
	});

	describe("needs", () => {
		const group = (needs: Record<string, string[]>) =>
			d("p", "pipe", "", [
				d(
					"(build+lint+test)",
					"parallel",
					"g",
					[
						d("build", "step", "g:build"),
						d("lint", "step", "g:lint"),
						d("test", "step", "g:test"),
					],
					{ policy: { settle: true, needs } },
				),
			]);

		test("shows needs on the branch line, not on the group line", () => {
			expect(renderTree(group({ test: ["build", "lint"] }))).toBe(
				[
					"p",
					"└─ parallel  settle",
					"   ├─ build",
					"   ├─ lint",
					"   └─ test  needs=build,lint",
				].join("\n"),
			);
		});

		test("a dependent skipped by a failed dependency", () => {
			const run = viewOf({
				children: [
					leaf("g", {
						kind: "parallel",
						children: [
							leaf("g:build", { name: "build", status: "error", duration: 3 }),
							leaf("g:lint", { name: "lint", duration: 4 }),
							leaf("g:test", {
								name: "test",
								status: "skipped",
								attempts: 0,
							}),
						],
					}),
				],
			});
			expect(renderTree(group({ test: ["build"] }), run)).toBe(
				[
					"p  ✓ ok",
					"└─ parallel  settle  ✓ ok",
					"   ├─ build  ✗ error 3ms",
					"   ├─ lint  ✓ ok 4ms",
					"   └─ test  needs=build  – skipped",
				].join("\n"),
			);
		});

		test("a group without needs is unchanged", () => {
			expect(renderTree(group({}))).not.toContain("needs");
		});
	});
});
