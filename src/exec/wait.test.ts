import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";
import { toMermaid } from "../observe/mermaid";
import { monitor } from "../observe/monitor";
import { renderTree } from "../observe/render";
import type { Clock, PipeEvent, SnapshotData } from "../types";

class Boom extends Error {
	override name = "Boom";
}

type Decision = { approved: boolean; by: string };
const decision = (raw: unknown): Decision => {
	const value = raw as Partial<Decision>;
	if (typeof value?.approved !== "boolean" || typeof value.by !== "string")
		throw new Boom("not a decision");
	return { approved: value.approved, by: value.by };
};

/** A clock frozen at 1000 ms, so deadlines are known. */
const clock: Clock = { now: () => 1000, sleep: () => Promise.resolve() };

function recorder() {
	const events: PipeEvent[] = [];
	const lines = () =>
		events.flatMap((e) => {
			if (e.type === "node:start") return [`start ${e.path}`];
			if (e.type === "node:end") return [`end ${e.path} ${e.status}`];
			if (e.type === "run:end") return [`run ${e.status}`];
			return [];
		});
	return { observer: (e: PipeEvent) => events.push(e), events, lines };
}

async function rejection(promise: unknown): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("did not reject");
}

function suspendedOf(error: unknown) {
	if (!(error instanceof EsteiraError) || error.code !== "suspended")
		throw new Error(`not suspended: ${String(error)}`);
	return error.details;
}

const approvals = () => {
	const calls = { data: 0, done: 0 };
	const flow = pipe<{ id: string; total: number }, string>("approvals")(
		{ order: (s) => ({ id: s.input.id, total: s.input.total }) },
		{
			approval: {
				wait: {
					data: (s, ctx) => {
						calls.data++;
						return { total: s.order.total, path: ctx.path };
					},
					validate: decision,
					deadline: 500,
				},
			},
		},
		{
			done: (s) => {
				calls.done++;
				return `${s.order.id} ${s.approval.approved ? "approved" : "rejected"} by ${s.approval.by}`;
			},
		},
	);
	return { flow, calls };
};

describe("wait", () => {
	test("run rejects with EsteiraError suspended; resume with the signal finishes", async () => {
		const { flow, calls } = approvals();
		const rec = recorder();
		const error = await rejection(
			flow.run({ id: "o1", total: 10 }, { observers: [rec.observer], clock }),
		);
		const { snapshot, waits } = suspendedOf(error);
		expect((error as Error).message).toBe(
			'esteira: the run is suspended, waiting at "approval"',
		);
		expect(failureOf(error)).toBeUndefined();
		expect(waits).toEqual([
			{
				path: "approval",
				token: expect.any(String),
				data: { total: 10, path: "approval" },
				deadline: 1500,
			},
		]);
		expect(snapshot).toMatchObject({
			format: "esteira-snapshot/2",
			pipe: "approvals",
			at: "approval",
			state: { order: { id: "o1", total: 10 } },
			suspended: {
				approval: {
					token: waits[0]?.token,
					data: { total: 10, path: "approval" },
					deadline: 1500,
				},
			},
		});
		expect(snapshot.trail.map((e) => `${e.path} ${e.status}`)).toEqual([
			"order ok",
			"approval suspended",
		]);
		expect(rec.lines()).toEqual([
			"start order",
			"end order ok",
			"start approval",
			"end approval suspended",
			"run suspended",
		]);
		expect(calls).toEqual({ data: 1, done: 0 });

		const resumed = recorder();
		const out = await flow.resume(
			JSON.parse(JSON.stringify(snapshot)) as never,
			{
				signals: { approval: { approved: true, by: "ana" } },
				observers: [resumed.observer],
			},
		);
		expect(out).toBe("o1 approved by ana");
		expect(resumed.lines()).toEqual([
			"end order restored",
			"start approval",
			"end approval ok",
			"start done",
			"end done ok",
			"run ok",
		]);
		expect(calls).toEqual({ data: 1, done: 1 });
	});

	test("a signal by token works like one by path; the payload goes through validate", async () => {
		const { flow } = approvals();
		const { snapshot, waits } = suspendedOf(
			await rejection(flow.run({ id: "o2", total: 3 })),
		);
		const token = waits[0]?.token ?? "";
		expect(
			await flow.resume(snapshot as never, {
				signals: { [token]: { approved: false, by: "bo" } },
			}),
		).toBe("o2 rejected by bo");
	});

	test("without validate the payload is the output; without data nor deadline the wait has only a token", async () => {
		const flow = pipe<number>("plain")(
			{ answer: { wait: {} } },
			{ out: (s) => s.answer },
		);
		const { snapshot, waits } = suspendedOf(await rejection(flow.run(1)));
		expect(waits).toEqual([{ path: "answer", token: expect.any(String) }]);
		expect(
			await flow.resume(snapshot as never, { signals: { answer: 42 } }),
		).toBe(42);
	});

	test("validate rejecting the payload refuses the signal: nothing runs and the snapshot stays valid", async () => {
		const { flow, calls } = approvals();
		const { snapshot } = suspendedOf(
			await rejection(flow.run({ id: "o3", total: 1 })),
		);
		const rec = recorder();
		const error = await rejection(
			flow.resume(snapshot as never, {
				signals: { approval: { approved: "yes" } },
				observers: [rec.observer],
			}),
		);
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)).toEqual({
			pipe: "approvals",
			path: "approval",
			phase: "signal",
			attempt: 1,
		});
		expect(rec.events).toEqual([]);
		expect(calls.done).toBe(0);
		expect(
			await flow.resume(snapshot as never, {
				signals: { approval: { approved: true, by: "ana" } },
			}),
		).toBe("o3 approved by ana");
	});

	test("an async validate that rejects refuses the signal with its own error", async () => {
		const refusal = new Boom("later");
		const ran: string[] = [];
		const flow = pipe<number, number>("late")(
			{
				w: {
					wait: { validate: (): Promise<number> => Promise.reject(refusal) },
				},
			},
			{
				after: (s) => {
					ran.push("after");
					return s.w;
				},
			},
		);
		const { snapshot } = suspendedOf(await rejection(flow.run(1)));
		const error = await rejection(
			flow.resume(snapshot as never, { signals: { w: 1 } }),
		);
		expect(error).toBe(refusal);
		expect(failureOf(error)).toMatchObject({ path: "w", phase: "signal" });
		expect(ran).toEqual([]);
	});

	test("one refused signal refuses them all: no wait is answered", async () => {
		const ran: string[] = [];
		const validated: string[] = [];
		const flow = pipe<number, string>("both")(
			{
				parallel: {
					legal: {
						wait: {
							validate: (raw) => {
								validated.push("legal");
								return String(raw);
							},
						},
					},
					finance: {
						wait: {
							validate: (raw) => {
								validated.push("finance");
								if (typeof raw !== "number") throw new Boom("not a number");
								return raw;
							},
						},
					},
				},
			},
			{
				out: (s) => {
					ran.push("out");
					return `${s.legal}:${s.finance}`;
				},
			},
		);
		const { snapshot } = suspendedOf(await rejection(flow.run(0)));
		const rec = recorder();
		const error = await rejection(
			flow.resume(snapshot as never, {
				signals: { legal: "ok", finance: "x" },
				observers: [rec.observer],
			}),
		);
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)?.path).toBe("finance");
		expect(validated).toEqual(["legal", "finance"]);
		expect(rec.events).toEqual([]);
		expect(ran).toEqual([]);
		expect(
			await flow.resume(snapshot as never, {
				signals: { legal: "ok", finance: 2 },
			}),
		).toBe("ok:2");
	});

	test("in a sync pipe a refused signal throws before anything runs", () => {
		const ran: string[] = [];
		const flow = pipe.sync<number, number>("gate")(
			{
				w: {
					wait: {
						validate: (raw) => {
							if (typeof raw !== "number") throw new Boom("nan");
							return raw;
						},
					},
				},
			},
			{
				after: (s) => {
					ran.push("after");
					return s.w + 1;
				},
			},
		);
		const parked = flow.start(1);
		if (parked.status !== "suspended") throw new Error("expected suspended");
		let error: unknown;
		try {
			flow.resume(parked.snapshot, { signals: { w: "x" } });
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)).toMatchObject({ path: "w", phase: "signal" });
		expect(ran).toEqual([]);
		expect(flow.resume(parked.snapshot, { signals: { w: 2 } })).toBe(3);
	});

	test("a signal for a path or token that is not waiting is snapshot-mismatch with reason signal", async () => {
		const { flow } = approvals();
		const { snapshot } = suspendedOf(
			await rejection(flow.run({ id: "o4", total: 1 })),
		);
		const error = await rejection(
			flow.resume(snapshot as never, { signals: { order: true } }),
		);
		expect(error).toBeInstanceOf(EsteiraError);
		expect((error as EsteiraError<"snapshot-mismatch">).details).toEqual({
			reason: "signal",
			path: "order",
		});
		expect(failureOf(error)?.phase).toBe("snapshot");
		const noWaits = await rejection(
			flow.resume(
				{ ...snapshot, suspended: undefined, format: undefined } as never,
				{ signals: { approval: 1 } },
			),
		);
		expect((noWaits as EsteiraError<"snapshot-mismatch">).details.reason).toBe(
			"signal",
		);
		expect(() =>
			flow.resume(snapshot as never, { signals: 3 as never }),
		).toThrow(TypeError);
	});

	test("resume without a signal suspends again with the same token, data and deadline", async () => {
		const { flow, calls } = approvals();
		const first = suspendedOf(
			await rejection(flow.run({ id: "o5", total: 7 })),
		);
		const again = suspendedOf(
			await rejection(
				flow.resume(first.snapshot as never, {
					clock: { now: () => 9999, sleep: () => Promise.resolve() },
				}),
			),
		);
		expect(again.waits).toEqual(first.waits);
		expect(again.snapshot.suspended).toEqual(first.snapshot.suspended);
		expect(again.snapshot.runId).toBe(first.snapshot.runId);
		expect(calls.data).toBe(1);
	});

	test("two waits in a parallel: the other branches end, the next stage does not run", async () => {
		const ran: string[] = [];
		const flow = pipe<number, string>("pair")(
			{
				parallel: {
					legal: { wait: { validate: (raw) => String(raw) } },
					finance: { wait: { validate: (raw) => Number(raw) } },
					quote: (s) => {
						ran.push("quote");
						return s.input * 2;
					},
				},
			},
			{
				out: (s) => {
					ran.push("out");
					return `${s.legal}:${s.finance}:${s.quote}`;
				},
			},
		);
		const first = suspendedOf(await rejection(flow.run(5)));
		expect(first.waits.map((w) => w.path)).toEqual(["legal", "finance"]);
		expect(first.snapshot.state).toEqual({ quote: 10 });
		expect(first.snapshot.at).toBe("legal");
		expect(ran).toEqual(["quote"]);
		const rec = recorder();
		const second = suspendedOf(
			await rejection(
				flow.resume(first.snapshot as never, {
					signals: { legal: "ok" },
					observers: [rec.observer],
				}),
			),
		);
		expect(second.waits).toEqual(first.waits.slice(1));
		expect(second.snapshot.state).toEqual({ quote: 10, legal: "ok" });
		expect(rec.lines()).toContain("end (legal+finance+quote) suspended");
		expect(
			await flow.resume(second.snapshot as never, {
				signals: { [first.waits[1]?.token ?? ""]: "3" },
			}),
		).toBe("ok:3:10");
		expect(ran).toEqual(["quote", "out"]);
	});

	test("a failing sibling fails the group even when another branch suspended", async () => {
		const flow = pipe<number>("fails")({
			parallel: {
				w: { wait: {} },
				bad: async () => {
					await Promise.resolve();
					throw new Boom("bad");
				},
			},
		});
		const error = await rejection(flow.run(1));
		expect(error).toBeInstanceOf(Boom);
		const outcome = await flow.start(1);
		expect(outcome.status).toBe("error");
	});

	test("a wait in a map item: the other items go on; resume answers some items, then the rest", async () => {
		type Line = { sku: string; qty: number };
		const priced: string[] = [];
		const item = pipe<Line, number>("item")(
			{
				price: (s) => {
					priced.push(s.input.sku);
					return s.input.qty * 10;
				},
			},
			{
				ok: {
					wait: {
						data: (s) => ({ sku: s.input.sku }),
						validate: (raw) => raw === true,
					},
				},
			},
			{ total: (s) => (s.ok ? s.price : 0) },
		);
		const flow = pipe<Line[], number>("lines")(
			{ lines: { map: (s) => s.input, run: item, concurrency: 2 } },
			{ sum: (s) => s.lines.reduce((a, b) => a + b, 0) },
		);
		const input = [
			{ sku: "a", qty: 1 },
			{ sku: "b", qty: 2 },
			{ sku: "c", qty: 3 },
		];
		const first = suspendedOf(await rejection(flow.run(input)));
		expect(first.waits.map((w) => [w.path, w.data])).toEqual([
			["lines/~0/ok", { sku: "a" }],
			["lines/~1/ok", { sku: "b" }],
			["lines/~2/ok", { sku: "c" }],
		]);
		expect(first.snapshot.state).toEqual({
			lines: 3,
			"lines/~0/price": 10,
			"lines/~1/price": 20,
			"lines/~2/price": 30,
		});
		const second = suspendedOf(
			await rejection(
				flow.resume(first.snapshot as never, {
					signals: { "lines/~0/ok": true, "lines/~2/ok": false },
				}),
			),
		);
		expect(second.waits.map((w) => w.path)).toEqual(["lines/~1/ok"]);
		expect(second.waits[0]?.token).toBe(first.waits[1]?.token);
		expect(second.snapshot.state).toMatchObject({
			lines: 3,
			"lines/~0": 10,
			"lines/~2": 0,
		});
		expect(
			await flow.resume(second.snapshot as never, {
				signals: { "lines/~1/ok": true },
			}),
		).toBe(30);
		expect(priced).toEqual(["a", "b", "c"]);
		const template = await rejection(
			flow.resume(first.snapshot as never, { signals: { "lines/~/ok": true } }),
		);
		expect((template as EsteiraError<"snapshot-mismatch">).details.reason).toBe(
			"signal",
		);
	});

	test("a suspension is not retried and does not settle", async () => {
		let attempts = 0;
		const inner = pipe<number>("inner")(
			{
				count: () => {
					attempts++;
					return 1;
				},
			},
			{ w: { wait: {} } },
		);
		const flow = pipe<number>("outer")(
			{
				step: {
					run: { pipe: inner, from: (s) => s.input },
					retry: { times: 3 },
				},
			},
			{
				parallel: { s: { wait: {} }, t: () => 2 },
				settle: true,
			},
		);
		const first = suspendedOf(await rejection(flow.run(1)));
		expect(attempts).toBe(1);
		expect(first.waits.map((w) => w.path)).toEqual(["step/w"]);
		const second = suspendedOf(
			await rejection(
				flow.resume(first.snapshot as never, { signals: { "step/w": "x" } }),
			),
		);
		expect(second.waits.map((w) => w.path)).toEqual(["s"]);
		expect(second.snapshot.state).toMatchObject({ t: { ok: true, value: 2 } });
		expect(attempts).toBe(1);
	});

	test("onSnapshot gets the snapshot of the suspension last; an error of it fails the run", async () => {
		const { flow } = approvals();
		const seen: SnapshotData[] = [];
		const { snapshot } = suspendedOf(
			await rejection(
				flow.run(
					{ id: "o6", total: 1 },
					{ onSnapshot: (s) => void seen.push(s as SnapshotData) },
				),
			),
		);
		expect(seen.map((s) => s.at)).toEqual(["approval", "approval"]);
		expect(seen.at(-1)).toBe(snapshot as SnapshotData);
		expect(seen[0]?.suspended).toBeUndefined();
		const error = await rejection(
			flow.run(
				{ id: "o7", total: 1 },
				{
					onSnapshot: async (s) => {
						if (s.suspended) throw new Boom("store down");
					},
				},
			),
		);
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)).toMatchObject({
			path: "approval",
			phase: "snapshot",
		});
	});

	test("start gives the three outcomes and never rejects", async () => {
		const { flow } = approvals();
		const suspended = await flow.start({ id: "o8", total: 2 });
		expect(suspended.status).toBe("suspended");
		if (suspended.status !== "suspended") return;
		expect(suspended.waits.map((w) => w.path)).toEqual(["approval"]);
		expect(suspended.snapshot.suspended?.approval?.token).toBe(
			suspended.waits[0]?.token,
		);
		const plain = pipe<number, number>("plain")({ x: (s) => s.input + 1 });
		expect(await plain.start(1)).toEqual({ status: "ok", output: 2 });
		const failing = pipe<number>("failing")({
			x: () => {
				throw new Boom("x");
			},
		});
		const failed = await failing.start(1, { onSnapshot: () => {} });
		expect(failed).toEqual({ status: "error", error: expect.any(Boom) });
		const later = pipe<number>("later")(
			{ a: (s) => s.input },
			{
				b: () => {
					throw new Boom("b");
				},
			},
		);
		const withSnapshot = await later.start(1, { onSnapshot: () => {} });
		expect(withSnapshot).toMatchObject({
			status: "error",
			snapshot: { at: "b", state: { a: 1 } },
		});
	});

	test("sync: a wait suspends without a promise; start and resume are sync too", () => {
		const flow = pipe.sync<number, number>("sync-wait")(
			{ double: (s) => s.input * 2 },
			{ factor: { wait: { validate: (raw) => Number(raw) } } },
			{ out: (s) => s.double * s.factor },
		);
		let caught: unknown;
		try {
			flow.run(3);
		} catch (error) {
			caught = error;
		}
		const { snapshot } = suspendedOf(caught);
		expect(flow.resume(snapshot as never, { signals: { factor: "5" } })).toBe(
			30,
		);
		const outcome = flow.start(3);
		expect(outcome.status).toBe("suspended");
		if (outcome.status === "suspended")
			expect(
				flow.start(4).status === "suspended" &&
					flow.resume(outcome.snapshot, { signals: { factor: 2 } }),
			).toBe(12);
		expect(
			pipe
				.sync<number, number>("ok")({ x: (s) => s.input })
				.start(1),
		).toEqual({ status: "ok", output: 1 });
		const bad = pipe.sync<number>("bad")({
			x: () => {
				throw new Boom("x");
			},
		});
		expect(bad.start(1)).toEqual({ status: "error", error: expect.any(Boom) });
		const asyncValidate = pipe.sync<number>("av")({
			w: { wait: { validate: (raw) => Promise.resolve(raw) as never } },
		});
		const parked = asyncValidate.start(1);
		if (parked.status !== "suspended") throw new Error("expected suspended");
		expect(() =>
			asyncValidate.resume(parked.snapshot, { signals: { w: 1 } }),
		).toThrow("returned a promise in a sync pipe");
	});

	test("the observers show suspended: monitor, renderTree and toMermaid", async () => {
		const { flow } = approvals();
		const m = monitor();
		await rejection(
			flow.run({ id: "o9", total: 1 }, { observers: [m], runId: "r" }),
		);
		const view = m.get("r");
		expect(view?.status).toBe("suspended");
		expect(m.current("r")).toEqual([]);
		const tree = renderTree(flow.describe(), view);
		expect(tree).toContain("approval [wait]");
		expect(tree).toContain("⏸ suspended");
		expect(toMermaid(flow.describe(), view)).toContain("classDef suspended");
		expect(flow.describe().children[1]).toEqual({
			name: "approval",
			kind: "wait",
			path: "approval",
			mode: "async",
			children: [],
		});
	});

	test("declaration errors", () => {
		const declare =
			(value: unknown, sync = false) =>
			() =>
				sync
					? pipe.sync("bad")({ w: value } as never)
					: pipe("bad")({ w: value } as never);
		expect(declare({ wait: 1 })).toThrow("wait must be an object");
		expect(declare({ wait: { other: 1 } })).toThrow('unknown key "other"');
		expect(declare({ wait: {}, extra: 1 })).toThrow('unknown key "extra"');
		expect(declare({ wait: { data: 1 } })).toThrow(
			"wait.data must be a function",
		);
		expect(declare({ wait: { validate: "x" } })).toThrow(
			"wait.validate must be a function",
		);
		expect(declare({ wait: { deadline: -1 } })).toThrow(
			"wait.deadline must be a number of ms >= 0",
		);
		expect(declare({ wait: { data: async () => 1 } }, true)).toThrow(
			"a sync pipe cannot have an async wait.data",
		);
	});

	test("replace cannot add a wait to a pipe that has none", async () => {
		const flow = pipe<number>("none")({ a: (s) => s.input });
		await expect(flow.run(1, { replace: { a: { wait: {} } } })).rejects.toThrow(
			'replace cannot put a wait at "a"',
		);
		const { flow: withWait } = approvals();
		const replaced = await rejection(
			withWait.run(
				{ id: "x", total: 1 },
				{ replace: { order: { wait: {} } } as never },
			),
		);
		expect(suspendedOf(replaced).waits.map((w) => w.path)).toEqual(["order"]);
	});
});

describe("snapshot format", () => {
	test("format and suspended are checked; a v1 snapshot without format still resumes", async () => {
		const { flow } = approvals();
		const { snapshot } = suspendedOf(
			await rejection(flow.run({ id: "f", total: 1 })),
		);
		const reason = async (bad: unknown) =>
			(
				(await rejection(
					flow.resume(bad as never),
				)) as EsteiraError<"snapshot-mismatch">
			).details;
		expect(await reason({ ...snapshot, format: "esteira-snapshot/9" })).toEqual(
			{
				reason: "shape",
			},
		);
		expect(await reason({ ...snapshot, format: undefined })).toEqual({
			reason: "shape",
		});
		expect(
			await reason({ ...snapshot, suspended: { approval: { data: 1 } } }),
		).toEqual({ reason: "shape" });
		expect(
			await reason({
				...snapshot,
				suspended: { order: { token: "t" } },
			}),
		).toEqual({ reason: "path", path: "order" });
		const v1 = { ...snapshot, format: undefined, suspended: undefined };
		const again = suspendedOf(await rejection(flow.resume(v1 as never)));
		expect(again.waits[0]?.token).not.toBe(snapshot.suspended?.approval?.token);
	});
});
