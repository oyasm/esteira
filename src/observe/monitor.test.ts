import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import type { Description } from "../domain/node";
import { manualClock } from "../exec/clock";
import { deferred } from "../testing/deferred";
import {
	CardDeclined,
	checkoutDescription,
	makeCheckout,
	type Orders,
} from "../testing/fixtures";
import type { NodeStatus, PipeEvent } from "../types";
import { toMermaid } from "./mermaid";
import { monitor } from "./monitor";
import { renderTree } from "./render";

type Ev<T extends PipeEvent["type"]> = Omit<
	Extract<PipeEvent, { type: T }>,
	"type" | "runId" | "at"
> & { at?: number; runId?: string };

/** Builders of synthetic events for run "r". */
const ev = {
	runStart: (extra: Partial<Ev<"run:start">> = {}): PipeEvent => ({
		type: "run:start",
		runId: "r",
		pipe: "checkout",
		mode: "async",
		resumed: false,
		at: 0,
		description: checkoutDescription,
		...extra,
	}),
	start: (path: string, attempt = 1, at = 0, extra = {}): PipeEvent => ({
		type: "node:start",
		runId: "r",
		path,
		name: path.split(/[/:]/).pop() ?? path,
		kind: "step",
		attempt,
		at,
		...extra,
	}),
	end: (
		path: string,
		status: NodeStatus = "ok",
		extra: Partial<Ev<"node:end">> = {},
	): PipeEvent => ({
		type: "node:end",
		runId: "r",
		path,
		status,
		attempt: 1,
		duration: 5,
		at: 5,
		...extra,
	}),
	choice: (path: string, choice: string): PipeEvent => ({
		type: "node:choice",
		runId: "r",
		path,
		choice,
		at: 0,
	}),
	retry: (path: string, attempt: number, error: unknown): PipeEvent => ({
		type: "node:retry",
		runId: "r",
		path,
		attempt,
		delay: 0,
		error,
		at: 0,
	}),
	runEnd: (
		status: "ok" | "error" | "aborted" = "ok",
		extra: Partial<Ev<"run:end">> = {},
	): PipeEvent => ({
		type: "run:end",
		runId: "r",
		pipe: "checkout",
		status,
		duration: 100,
		at: 100,
		...extra,
	}),
};

function statuses(m: ReturnType<typeof monitor>, runId = "r") {
	const out: Record<string, string> = {};
	const walk = (node: {
		path: string;
		status: string;
		children: readonly unknown[];
	}) => {
		out[node.path] = node.status;
		for (const child of node.children) walk(child as typeof node);
	};
	const view = m.get(runId);
	if (view) walk(view.root);
	return out;
}

function nodeOf(m: ReturnType<typeof monitor>, path: string, runId = "r") {
	type N = NonNullable<ReturnType<typeof m.get>>["root"];
	const find = (node: N): N | undefined => {
		if (node.path === path) return node;
		for (const child of node.children) {
			const found = find(child);
			if (found) return found;
		}
		return undefined;
	};
	const view = m.get(runId);
	return view ? find(view.root) : undefined;
}

describe("monitor, synthetic events", () => {
	test("get returns undefined for an unknown run", () => {
		const m = monitor();
		expect(m.get("nope")).toBeUndefined();
		expect(m.current("nope")).toBeUndefined();
	});

	test("run:start builds the tree from description with every node pending", () => {
		const m = monitor();
		m(ev.runStart());
		const view = m.get("r");
		expect(view?.status).toBe("running");
		expect(view?.root.status).toBe("running");
		expect(statuses(m)).toEqual({
			"": "running",
			user: "pending",
			"(profile+orders)": "pending",
			profile: "pending",
			"profile/raw": "pending",
			"profile/profile": "pending",
			orders: "pending",
			review: "pending",
			payment: "pending",
			"payment:pix": "pending",
			"payment:card": "pending",
			"payment:card/auth": "pending",
			"payment:card/capture": "pending",
			receipt: "pending",
		});
		// The when and its target, the card step and its pipe: one node each.
		expect(nodeOf(m, "review")?.kind).toBe("when");
		expect(nodeOf(m, "review")?.children).toEqual([]);
		expect(nodeOf(m, "payment:card")?.kind).toBe("step");
		expect(nodeOf(m, "payment")?.cases).toEqual(["pix", "card"]);
	});

	test("node lifecycle sets running, then ok with duration and attempts", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("user", 1, 3));
		expect(nodeOf(m, "user")).toMatchObject({
			status: "running",
			attempts: 1,
			startedAt: 3,
		});
		expect(m.current("r")).toEqual(["user"]);
		m(ev.end("user", "ok", { duration: 7, at: 10 }));
		expect(nodeOf(m, "user")).toMatchObject({
			status: "ok",
			attempts: 1,
			duration: 7,
			endedAt: 10,
		});
		expect(m.current("r")).toEqual([]);
	});

	test("strategy choice is recorded and other cases become skipped", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("payment"));
		m(ev.choice("payment", "pix"));
		expect(nodeOf(m, "payment")?.choice).toBe("pix");
		expect(statuses(m)).toMatchObject({
			"payment:pix": "pending",
			"payment:card": "skipped",
			"payment:card/auth": "skipped",
			"payment:card/capture": "skipped",
		});
	});

	test("otherwise is resolved when no case matches the choice", () => {
		const m = monitor();
		const description = {
			name: "p",
			kind: "pipe" as const,
			path: "",
			mode: "async" as const,
			children: [
				{
					name: "pick",
					kind: "strategy" as const,
					path: "pick",
					mode: "async" as const,
					cases: ["a", "otherwise"],
					children: [
						{
							name: "a",
							kind: "step" as const,
							path: "pick:a",
							mode: "async" as const,
							children: [],
						},
						{
							name: "otherwise",
							kind: "step" as const,
							path: "pick:otherwise",
							mode: "async" as const,
							children: [],
						},
					],
				},
			],
		};
		m(ev.runStart({ pipe: "p", description }));
		m(ev.start("pick"));
		m(ev.choice("pick", "zzz"));
		expect(statuses(m)).toMatchObject({
			"pick:a": "skipped",
			"pick:otherwise": "pending",
		});
	});

	test("when skipped marks the node and its merged target skipped", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("review"));
		m(ev.end("review", "skipped"));
		expect(nodeOf(m, "review")?.status).toBe("skipped");
	});

	test("a branch skipped by its dependency ends skipped without a start", () => {
		const m = monitor();
		const branch = (name: string): Description => ({
			name,
			kind: "step",
			path: `g:${name}`,
			mode: "async",
			children: [],
		});
		const description: Description = {
			name: "checkout",
			kind: "pipe",
			path: "",
			mode: "async",
			children: [
				{
					name: "(a+b)",
					kind: "parallel",
					path: "g",
					mode: "async",
					policy: { settle: true, needs: { b: ["a"] } },
					children: [branch("a"), branch("b")],
				},
			],
		};
		m(ev.runStart({ description }));
		m(ev.start("g", 1, 0, { kind: "parallel" }));
		m(ev.start("g:a"));
		m(ev.end("g:a", "error"));
		m(ev.end("g:b", "skipped", { duration: 0 }));
		expect(statuses(m)["g:a"]).toBe("error");
		expect(statuses(m)["g:b"]).toBe("skipped");
		expect(nodeOf(m, "g:b")?.attempts).toBe(1);
	});

	test("retry counts attempts and resets descendants of a nested pipe", () => {
		const m = monitor();
		const boom = new CardDeclined("no");
		m(ev.runStart());
		m(ev.start("payment"));
		m(ev.choice("payment", "card"));
		m(ev.start("payment:card", 1));
		m(ev.start("payment:card/auth"));
		m(ev.end("payment:card/auth"));
		m(ev.start("payment:card/capture"));
		m(ev.end("payment:card/capture", "error", { error: boom }));
		m(ev.retry("payment:card", 1, boom));
		expect(nodeOf(m, "payment:card")).toMatchObject({
			attempts: 1,
			error: boom,
		});
		expect(nodeOf(m, "payment:card/auth")).toMatchObject({
			status: "pending",
			attempts: 0,
		});
		expect("duration" in (nodeOf(m, "payment:card/auth") ?? {})).toBe(false);
		m(ev.start("payment:card", 2));
		expect(nodeOf(m, "payment:card")?.attempts).toBe(2);
		expect(nodeOf(m, "payment:card")?.status).toBe("running");
	});

	test("failedAt points to the first node that ended with error or timeout", () => {
		const m = monitor();
		const boom = new Error("x");
		m(ev.runStart());
		m(ev.start("payment:card/capture"));
		m(ev.end("payment:card/capture", "error", { error: boom }));
		m(ev.end("payment:card", "error", { error: boom }));
		m(ev.end("payment", "error", { error: boom }));
		m(ev.runEnd("error", { error: boom }));
		const view = m.get("r");
		expect(view?.failedAt).toBe("payment:card/capture");
		expect(view?.error).toBe(boom);
		expect(view?.root.error).toBe(boom);
		expect(view?.status).toBe("error");
	});

	test("parallel failure: failing branch error, siblings aborted", () => {
		const m = monitor();
		const boom = new Error("x");
		m(ev.runStart());
		m(ev.start("(profile+orders)"));
		m(ev.start("profile"));
		m(ev.start("profile/raw"));
		m(ev.start("orders"));
		m(ev.end("orders", "error", { error: boom }));
		m(ev.end("profile/raw", "aborted", { error: boom }));
		m(ev.end("profile", "aborted", { error: boom }));
		m(ev.end("(profile+orders)", "error", { error: boom }));
		expect(statuses(m)).toMatchObject({
			"(profile+orders)": "error",
			profile: "aborted",
			"profile/raw": "aborted",
			"profile/profile": "pending",
			orders: "error",
		});
		expect(m.get("r")?.failedAt).toBe("orders");
	});

	test("timeout status is recorded", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("user"));
		m(ev.end("user", "timeout", { error: new Error("t") }));
		expect(nodeOf(m, "user")?.status).toBe("timeout");
		expect(m.get("r")?.failedAt).toBe("user");
	});

	test("captured values are stored only when present in events", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("user"));
		m(ev.end("user"));
		const plain = nodeOf(m, "user");
		expect(plain && "input" in plain).toBe(false);
		expect(plain && "output" in plain).toBe(false);
		m(ev.start("receipt", 1, 0, { input: { a: 1 } }));
		m(ev.end("receipt", "ok", { output: undefined }));
		const captured = nodeOf(m, "receipt");
		expect(captured?.input).toEqual({ a: 1 });
		expect(captured && "output" in captured).toBe(true);
	});

	test("restored nodes come without node:start and keep status restored", () => {
		const m = monitor();
		m(ev.runStart({ resumed: true }));
		m(ev.end("user", "restored", { attempt: 0, duration: 0 }));
		expect(nodeOf(m, "user")).toMatchObject({
			status: "restored",
			attempts: 0,
		});
		expect(m.runs()[0]?.resumed).toBe(true);
	});

	test("a nested pipe restored whole marks its descendants restored", () => {
		const m = monitor();
		m(ev.runStart({ resumed: true }));
		m(ev.start("(profile+orders)"));
		m(ev.end("profile", "restored", { attempt: 0, duration: 0 }));
		expect(nodeOf(m, "profile/raw")).toMatchObject({
			status: "restored",
			duration: 0,
			attempts: 0,
		});
		expect(nodeOf(m, "profile/profile")?.status).toBe("restored");
		expect(nodeOf(m, "orders")?.status).toBe("pending");
	});

	test("a nested pipe restored in part keeps the real status of what ran again", () => {
		const m = monitor();
		m(ev.runStart({ resumed: true }));
		m(ev.start("payment"));
		m(ev.choice("payment", "card"));
		m(ev.start("payment:card"));
		m(ev.end("payment:card/auth", "restored", { attempt: 0, duration: 0 }));
		m(ev.start("payment:card/capture"));
		m(ev.end("payment:card/capture", "ok", { duration: 9 }));
		m(ev.end("payment:card", "ok", { duration: 10 }));
		expect(statuses(m)).toMatchObject({
			"payment:card": "ok",
			"payment:card/auth": "restored",
			"payment:card/capture": "ok",
		});
	});

	test("run:end marks still running nodes aborted", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("user"));
		m(ev.runEnd("aborted"));
		expect(nodeOf(m, "user")?.status).toBe("aborted");
		expect(m.get("r")?.status).toBe("aborted");
		expect(m.current("r")).toEqual([]);
	});

	test("keeps the last N runs, evicting the oldest finished first", () => {
		const m = monitor({ limit: 2 });
		m(ev.runStart({ runId: "a" }));
		m(ev.runStart({ runId: "b" }));
		m(ev.runEnd("ok", { runId: "b" }));
		m(ev.runStart({ runId: "c" }));
		expect(m.runs().map((r) => r.runId)).toEqual(["a", "c"]);
		m(ev.runStart({ runId: "d" }));
		// None finished: the oldest goes.
		expect(m.runs().map((r) => r.runId)).toEqual(["c", "d"]);
	});

	test("limit below 1 throws RangeError", () => {
		expect(() => monitor({ limit: 0 })).toThrow(RangeError);
		expect(() => monitor({ limit: -1 })).toThrow(RangeError);
		expect(() => monitor({ limit: 1.5 })).toThrow(RangeError);
	});

	test("events for unknown or evicted runs are ignored", () => {
		const m = monitor({ limit: 1 });
		m(ev.start("user", 1, 0, { runId: "ghost" }));
		expect(m.runs()).toEqual([]);
		m(ev.runStart({ runId: "a" }));
		m(ev.runEnd("ok", { runId: "a" }));
		m(ev.runStart({ runId: "b" }));
		m(ev.start("user", 1, 0, { runId: "a" }));
		expect(m.get("a")).toBeUndefined();
	});

	test("a reused runId replaces the previous entry", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("user"));
		m(ev.runEnd("ok"));
		m(ev.runStart({ at: 50 }));
		expect(m.runs()).toHaveLength(1);
		expect(m.get("r")?.startedAt).toBe(50);
		expect(nodeOf(m, "user")?.status).toBe("pending");
	});

	test("nested run:start with the same runId and another pipe is ignored", () => {
		const m = monitor();
		m(ev.runStart());
		m(ev.start("user"));
		m(ev.runStart({ pipe: "other", description: undefined }));
		m(ev.runEnd("ok", { pipe: "other" }));
		expect(m.get("r")?.pipe).toBe("checkout");
		expect(m.get("r")?.status).toBe("running");
		expect(nodeOf(m, "user")?.status).toBe("running");
	});

	test("without description, the tree is built lazily from paths", () => {
		const m = monitor();
		m(ev.runStart({ description: undefined }));
		m(ev.start("payment", 1, 0, { kind: "strategy" }));
		m(ev.start("payment:card/auth"));
		const view = m.get("r");
		expect(view?.root.children.map((c) => c.path)).toEqual(["payment"]);
		const payment = view?.root.children[0];
		expect(payment?.kind).toBe("strategy");
		expect(payment?.children[0]?.path).toBe("payment:card");
		expect(payment?.children[0]?.children[0]?.path).toBe("payment:card/auth");
		expect(m.current("r")).toEqual(["payment:card/auth"]);
	});

	test("pipes option supplies the description when the event has none", () => {
		const m = monitor({
			pipes: [{ name: "checkout", describe: () => checkoutDescription }],
		});
		m(ev.runStart({ description: undefined }));
		expect(Object.keys(statuses(m))).toHaveLength(14);
	});

	test("get returns a copy", () => {
		const m = monitor();
		m(ev.runStart());
		const view = m.get("r");
		(view?.root.children as unknown[]).length = 0;
		expect(m.get("r")?.root.children.length).toBe(5);
	});

	test("subscribe is called after apply; unsubscribe stops it; a throwing listener is isolated", () => {
		const m = monitor();
		const seen: string[] = [];
		m.subscribe(() => {
			throw new Error("listener");
		});
		const stop = m.subscribe((e) => {
			seen.push(`${e.type}:${m.get("r")?.status ?? "-"}`);
		});
		m(ev.runStart());
		m(ev.runEnd("ok"));
		stop();
		m(ev.runStart());
		expect(seen).toEqual(["run:start:running", "run:end:ok"]);
	});

	test("runs lists summaries oldest first", () => {
		const m = monitor();
		m(ev.runStart({ runId: "a", at: 1 }));
		m(ev.runStart({ runId: "b", at: 2 }));
		m(ev.runEnd("ok", { runId: "a", duration: 9, at: 10 }));
		expect(m.runs()).toEqual([
			{
				runId: "a",
				pipe: "checkout",
				mode: "async",
				status: "ok",
				resumed: false,
				startedAt: 1,
				endedAt: 10,
				duration: 9,
			},
			{
				runId: "b",
				pipe: "checkout",
				mode: "async",
				status: "running",
				resumed: false,
				startedAt: 2,
			},
		]);
	});
});

describe("monitor, real runs", () => {
	test("resume: a nested pipe restored whole renders its children restored", async () => {
		let declined = true;
		const checkout = makeCheckout({
			fetchOrders: () => ({ method: "card", total: 10 }),
			capture: () => {
				if (declined) throw new CardDeclined("no");
				return { id: "card-ok", via: "card" };
			},
		});
		let last: unknown;
		const clock = manualClock();
		const first = checkout
			.run(
				{ userId: "u1" },
				{
					runId: "res-1",
					clock,
					onSnapshot: (s) => {
						last = s;
					},
				},
			)
			.catch(() => undefined);
		await clock.runAll();
		await first;
		declined = false;
		const live = monitor();
		await checkout.resume(JSON.parse(JSON.stringify(last)), {
			observers: [live],
		});
		const view = live.get("res-1");
		expect(view?.resumed).toBe(true);
		const text = renderTree(checkout.describe(), view);
		expect(text).toContain("│  ├─ profile [pipe]  ↺ restored 0ms");
		expect(text).toContain("│  │  ├─ raw  ↺ restored 0ms");
		expect(text).toContain("│  │  └─ profile  ↺ restored 0ms");
		expect(text).toContain("│     ├─ auth  ↺ restored 0ms");
		expect(text).toContain("│     └─ capture  ✓ ok");
		const chart = toMermaid(checkout.describe(), view);
		expect(chart).toContain('n2["raw<br/>restored 0ms"]');
		expect(chart).not.toContain("pending");
	});

	test("current answers which step is running mid-run", async () => {
		// README: Testing
		const raw = deferred<{ score: number }>();
		const orders = deferred<Orders>();
		const checkout = makeCheckout({
			raw: () => raw.promise,
			fetchOrders: () => orders.promise,
		});
		const live = monitor();
		const done = checkout.run(
			{ userId: "u1" },
			{ observers: [live], runId: "run-1" },
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(live.current("run-1")).toEqual(["profile/raw", "orders"]);
		raw.resolve({ score: 80 });
		orders.resolve({ method: "pix", total: 10 });
		expect(await done).toEqual({ receipt: "u1:pix-1" });
		expect(live.current("run-1")).toEqual([]);
	});

	test("full checkout run ends with every node in a final status", async () => {
		const live = monitor();
		await makeCheckout().run(
			{ userId: "u1" },
			{ observers: [live], runId: "ok-1" },
		);
		expect(statuses(live, "ok-1")).toEqual({
			"": "ok",
			user: "ok",
			"(profile+orders)": "ok",
			profile: "ok",
			"profile/raw": "ok",
			"profile/profile": "ok",
			orders: "ok",
			review: "skipped",
			payment: "ok",
			"payment:pix": "ok",
			"payment:card": "skipped",
			"payment:card/auth": "skipped",
			"payment:card/capture": "skipped",
			receipt: "ok",
		});
		expect(nodeOf(live, "payment", "ok-1")?.choice).toBe("pix");
	});

	test("a failed card run: attempts, failedAt and renderTree", async () => {
		const clock = manualClock();
		const live = monitor();
		const checkout = makeCheckout({
			fetchOrders: () => ({ method: "card", total: 10 }),
			capture: () => {
				throw new CardDeclined("insufficient funds");
			},
		});
		const run = checkout.run(
			{ userId: "u1" },
			{ observers: [live], runId: "card-1", clock },
		);
		const caught = run.catch((error: unknown) => error);
		await clock.runAll();
		const error = await caught;
		expect(error).toBeInstanceOf(CardDeclined);
		const view = live.get("card-1");
		expect(view?.failedAt).toBe("payment:card/capture");
		expect(nodeOf(live, "payment:card", "card-1")?.attempts).toBe(4);
		expect(renderTree(checkout.describe(), view)).toContain(
			"card [pipe]  retry=3 timeout=2000ms  ✗ error 600ms attempts=4 CardDeclined: insufficient funds",
		);
	});

	test("works with pipe.sync", () => {
		const live = monitor();
		const p = pipe.sync<number, number>("sync")(
			{ a: (s) => s.input + 1 },
			{ b: { when: (s) => s.a > 10, run: (s) => s.a } },
			{ c: (s) => s.a * 2 },
		);
		expect(p.run(1, { observers: [live], runId: "s" })).toBe(4);
		expect(live.get("s")?.mode).toBe("sync");
		expect(statuses(live, "s")).toEqual({
			"": "ok",
			a: "ok",
			b: "skipped",
			c: "ok",
		});
	});
});
