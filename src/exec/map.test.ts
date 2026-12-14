import { describe, expect, test } from "bun:test";
import { fromJSON, pipe } from "../compose";
import { type EsteiraError, failureOf } from "../domain/errors";
import { toMermaid } from "../observe/mermaid";
import { monitor } from "../observe/monitor";
import { renderTree } from "../observe/render";
import type { Context, PipeEvent, PipeSpec, SnapshotData } from "../types";

class Boom extends Error {
	override name = "Boom";
}

type Order = { id: string; total: number };
const orders = (n: number): Order[] =>
	Array.from({ length: n }, (_, i) => ({ id: `o${i}`, total: i + 1 }));

function recorder() {
	const events: PipeEvent[] = [];
	const lines = () =>
		events.flatMap((e) => {
			if (e.type === "node:start") return [`start ${e.path} ${e.kind}`];
			if (e.type === "node:end") return [`end ${e.path} ${e.status}`];
			if (e.type === "node:items") return [`items ${e.path} ${e.count}`];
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

describe("map", () => {
	test("runs run once per item, in order, with { input: item }, ctx.index and ctx.parent", async () => {
		const seen: unknown[] = [];
		const p = pipe<{ orders: Order[] }, number[]>("map")(
			{ tenant: () => "acme" },
			{
				items: {
					map: (s) => s.input.orders,
					run: (s: { input: Order }, ctx: Context<{ tenant: string }>) => {
						seen.push([s.input.id, ctx.index, ctx.parent.tenant, ctx.path]);
						return s.input.total * 10;
					},
				},
			},
		);
		expect(await p.run({ orders: orders(3) })).toEqual([10, 20, 30]);
		expect(seen).toEqual([
			["o0", 0, "acme", "items/~0"],
			["o1", 1, "acme", "items/~1"],
			["o2", 2, "acme", "items/~2"],
		]);
	});

	test("an empty list gives []", async () => {
		const p = pipe<number[]>("empty")({
			items: { map: (s) => s.input, run: (s: { input: number }) => s.input },
		});
		expect(await p.run([])).toEqual([]);
	});

	test("a pipe as run gets the item as entry; its steps are below the item path", async () => {
		const parents: unknown[] = [];
		const sub = pipe<Order, string, { tag: string }>("sub")(
			{ double: (s) => s.input.total * 2 },
			{
				label: (s, ctx) => {
					parents.push(ctx.parent.tag);
					return `${s.input.id}:${s.double}:${ctx.index}`;
				},
			},
		);
		const p = pipe<Order[], string[]>("outer")(
			{ tag: () => "T" },
			{ items: { map: (s) => s.input, run: sub } },
		);
		const rec = recorder();
		expect(await p.run(orders(2), { observers: [rec.observer] })).toEqual([
			"o0:2:0",
			"o1:4:1",
		]);
		expect(parents).toEqual(["T", "T"]);
		expect(rec.lines()).toEqual([
			"start tag step",
			"end tag ok",
			"start items map",
			"items items 2",
			"start items/~0 pipe",
			"start items/~0/double step",
			"end items/~0/double ok",
			"start items/~0/label step",
			"end items/~0/label ok",
			"end items/~0 ok",
			"start items/~1 pipe",
			"start items/~1/double step",
			"end items/~1/double ok",
			"start items/~1/label step",
			"end items/~1/label ok",
			"end items/~1 ok",
			"end items ok",
		]);
	});

	test("concurrency limits the items running at once; 1 by default", async () => {
		const measure = async (concurrency?: number) => {
			let running = 0;
			let most = 0;
			const run = async (s: { input: number }) => {
				running++;
				most = Math.max(most, running);
				await new Promise((r) => setTimeout(r, 2));
				running--;
				return s.input;
			};
			const p = pipe<number[], number[]>("c")({
				items:
					concurrency === undefined
						? { map: (s) => s.input, run }
						: { map: (s) => s.input, run, concurrency },
			});
			expect(await p.run([1, 2, 3, 4, 5])).toEqual([1, 2, 3, 4, 5]);
			return most;
		};
		expect(await measure()).toBe(1);
		expect(await measure(2)).toBe(2);
		expect(await measure(10)).toBe(5);
	});

	test("sync: items run in order; concurrency is refused at declaration", () => {
		const p = pipe.sync<number[], number>("s")(
			{
				items: {
					map: (s) => s.input,
					run: (s: { input: number }) => s.input * 2,
				},
			},
			{ total: (s) => s.items.reduce((a, b) => a + b, 0) },
		);
		expect(p.run([1, 2, 3])).toBe(12);
		expect(() =>
			pipe.sync<number[]>("bad")({
				// @ts-expect-error no concurrency in a sync pipe
				items: {
					map: (s) => s.input,
					run: (s: { input: number }) => s.input,
					concurrency: 2,
				},
			}),
		).toThrow("concurrency is not accepted");
	});

	test("a failing item cancels the running ones and fails with the original error", async () => {
		const signals: AbortSignal[] = [];
		const p = pipe<number[]>("fail")({
			items: {
				map: (s) => s.input,
				run: async (s: { input: number }, ctx) => {
					signals.push(ctx.signal);
					if (s.input === 2) throw new Boom("item 2");
					await new Promise((r) => setTimeout(r, 20));
					return s.input;
				},
				concurrency: 3,
			},
		});
		const rec = recorder();
		const error = await rejection(
			p.run([1, 2, 3, 4], { observers: [rec.observer] }),
		);
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)?.path).toBe("items/~1");
		expect(signals[0]?.aborted).toBe(true);
		expect(rec.lines()).toContain("end items/~0 aborted");
		expect(rec.lines()).toContain("end items/~3 skipped");
		expect(rec.lines()).toContain("end items error");
		await new Promise((r) => setTimeout(r, 30));
	});

	test("failureOf points inside the item", async () => {
		const sub = pipe<number>("sub")({
			x: (s) => {
				if (s.input === 3) throw new Boom("three");
				return s.input;
			},
		});
		const p = pipe<number[]>("deep")({
			items: { map: (s) => s.input, run: sub },
		});
		const error = await rejection(p.run([1, 2, 3]));
		expect(failureOf(error)?.path).toBe("items/~2/x");
	});

	test("settle: every item ends; the list holds outcomes", async () => {
		const p = pipe<number[]>("settle")({
			items: {
				map: (s) => s.input,
				run: (s: { input: number }) => {
					if (s.input % 2 === 0) throw new Boom(`even ${s.input}`);
					return s.input;
				},
				settle: true,
			},
		});
		const out = (await p.run([1, 2, 3])) as {
			ok: boolean;
			value?: unknown;
			error?: unknown;
		}[];
		expect(out[0]).toEqual({ ok: true, value: 1 });
		expect(out[1]?.ok).toBe(false);
		expect(out[1]?.error).toBeInstanceOf(Boom);
		expect(out[2]).toEqual({ ok: true, value: 3 });
	});

	test("the map gives no array: TypeError, phase select", async () => {
		const p = pipe<number>("bad")({
			// @ts-expect-error map must give an array
			items: { map: (s) => s.input, run: (s: { input: number }) => s.input },
		});
		const error = await rejection(p.run(1));
		expect(error).toBeInstanceOf(TypeError);
		expect(failureOf(error)?.phase).toBe("select");
	});

	test("retry on the map runs the list and every item again; retry on the target, each item", async () => {
		let lists = 0;
		let calls = 0;
		const whole = pipe<number[]>("whole")({
			items: {
				map: (s) => {
					lists++;
					return s.input;
				},
				run: (s: { input: number }) => {
					calls++;
					if (calls === 2) throw new Boom("once");
					return s.input;
				},
				retry: { times: 1 },
			},
		});
		expect(await whole.run([1, 2])).toEqual([1, 2]);
		expect(lists).toBe(2);
		expect(calls).toBe(4);

		const tries = new Map<number, number>();
		const each = pipe<number[]>("each")({
			items: {
				map: (s) => s.input,
				run: {
					run: (s: { input: number }, ctx: Context<unknown>) => {
						tries.set(s.input, ctx.attempt);
						if (ctx.attempt === 1) throw new Boom("first");
						return s.input;
					},
					retry: { times: 1 },
				},
			},
		});
		expect(await each.run([5, 6])).toEqual([5, 6]);
		expect([...tries]).toEqual([
			[5, 2],
			[6, 2],
		]);
	});

	test("timeout on the map and on the target", async () => {
		const slow = async (s: { input: number }) => {
			await new Promise((r) => setTimeout(r, 30));
			return s.input;
		};
		const whole = pipe<number[]>("t1")({
			items: { map: (s) => s.input, run: slow, timeout: 5 },
		});
		const e1 = (await rejection(whole.run([1]))) as EsteiraError;
		expect(e1.code).toBe("timeout");
		expect(failureOf(e1)?.path).toBe("items");
		const each = pipe<number[]>("t2")({
			items: { map: (s) => s.input, run: { run: slow, timeout: 5 } },
		});
		const e2 = (await rejection(each.run([1]))) as EsteiraError;
		expect(e2.code).toBe("timeout");
		expect(failureOf(e2)?.path).toBe("items/~0");
		await new Promise((r) => setTimeout(r, 40));
	});

	test("resume in the middle of a map: done items restore, the others run", async () => {
		let failAt = 2;
		const calls: number[] = [];
		const make = () =>
			pipe<number[], number>("resume")(
				{
					items: {
						map: (s) => s.input,
						run: (s: { input: number }) => {
							calls.push(s.input);
							if (s.input === failAt) throw new Boom("crash");
							return s.input * 10;
						},
					},
				},
				{ total: (s) => s.items.reduce((a, b) => a + b, 0) },
			);
		const snaps: SnapshotData[] = [];
		const error = await rejection(
			make().run([0, 1, 2, 3, 4], { onSnapshot: (s) => void snaps.push(s) }),
		);
		const last = failureOf(error)?.snapshot as SnapshotData;
		expect(last.at).toBe("items");
		expect(last.state).toEqual({ items: 5, "items/~0": 0, "items/~1": 10 });
		const json = JSON.parse(JSON.stringify(last));
		failAt = -1;
		calls.length = 0;
		const rec = recorder();
		expect(await make().resume(json, { observers: [rec.observer] })).toBe(100);
		expect(calls).toEqual([2, 3, 4]);
		expect(rec.lines()).toContain("end items/~0 restored");
		expect(rec.lines()).toContain("end items/~1 restored");
		// rerun of an item runs it again
		calls.length = 0;
		expect(await make().resume(json, { rerun: ["items/~1"] })).toBe(100);
		expect(calls).toEqual([1, 2, 3, 4]);
	});

	test("sync: resume in the middle of a map", () => {
		let fail = true;
		const make = () =>
			pipe.sync<number[], number[]>("sync-resume")({
				items: {
					map: (s) => s.input,
					run: (s: { input: number }) => {
						if (fail && s.input === 3) throw new Boom("crash");
						return s.input * 2;
					},
				},
			});
		let last: SnapshotData | undefined;
		expect(() =>
			make().run([1, 2, 3], {
				onSnapshot: (s) => {
					last = s;
				},
			}),
		).toThrow("crash");
		expect(last?.state).toEqual({ items: 3, "items/~0": 2, "items/~1": 4 });
		fail = false;
		expect(make().resume(last as never)).toEqual([2, 4, 6]);
	});

	test("resume keeps the case a strategy chose inside an item", async () => {
		let fail = true;
		const picks: string[] = [];
		const line = pipe<{ kind: "a" | "b"; n: number }, number>("line")({
			pick: {
				strategy: (s) => {
					picks.push(s.input.kind);
					return s.input.kind;
				},
				cases: {
					a: {
						pipe: pipe<{ kind: "a" | "b"; n: number }, number>("ca")(
							{ one: (s) => s.input.n },
							{
								two: (s) => {
									if (fail && s.input.n === 2) throw new Boom("two");
									return s.one + 1;
								},
							},
						),
						from: (s) => s.input,
					},
					b: (s) => -s.input.n,
				},
			},
		});
		const make = () =>
			pipe<{ kind: "a" | "b"; n: number }[]>("choices")({
				items: { map: (s) => s.input, run: line },
			});
		const input = [
			{ kind: "b" as const, n: 1 },
			{ kind: "a" as const, n: 2 },
		];
		const error = await rejection(make().run(input, { onSnapshot: () => {} }));
		const snap = failureOf(error)?.snapshot as SnapshotData;
		expect(snap.state["items/~1/pick:a/one"]).toBe(2);
		fail = false;
		picks.length = 0;
		const rec = recorder();
		expect(
			await make().resume(snap as never, { observers: [rec.observer] }),
		).toEqual([-1, 3]);
		expect(picks).toEqual([]);
		expect(rec.lines()).toContain("end items/~1/pick:a/one restored");
	});

	test("resume after the map ended restores it whole", async () => {
		let calls = 0;
		const p = pipe<number[]>("whole")(
			{
				items: { map: (s) => s.input, run: (s: { input: number }) => ++calls },
			},
			{ after: (s) => s.items.length },
		);
		const snaps: SnapshotData[] = [];
		await p.run([7, 8], { onSnapshot: (s) => void snaps.push(s) });
		const atAfter = snaps.find((s) => s.at === "after");
		expect(atAfter?.state.items).toEqual([1, 2]);
		calls = 0;
		expect(await p.resume(atAfter as never)).toBe(2);
		expect(calls).toBe(0);
	});

	test("a list of another length on resume is a mismatch with reason items", async () => {
		const p = pipe<number[]>("mismatch")({
			items: {
				map: (s) => (s.input.length > 3 ? s.input : s.input.slice(0, 1)),
				run: (s: { input: number }) => {
					if (s.input === 2) throw new Boom("x");
					return s.input;
				},
			},
		});
		const error = await rejection(
			p.run([1, 2, 3, 4], { onSnapshot: () => {} }),
		);
		const snap = failureOf(error)?.snapshot as SnapshotData;
		const changed = { ...snap, input: [1, 2, 3] };
		const mismatch = (await rejection(
			p.resume(changed as never),
		)) as EsteiraError<"snapshot-mismatch">;
		expect(mismatch.code).toBe("snapshot-mismatch");
		expect(mismatch.details).toEqual({
			reason: "items",
			path: "items",
			expected: "4",
			actual: "1",
		});
		expect(failureOf(mismatch)?.phase).toBe("snapshot");
	});

	test("settle outcomes are stored and restored per item", async () => {
		const p = pipe<number[]>("so")({
			items: {
				map: (s) => s.input,
				run: (s: { input: number }) => {
					if (s.input === 1) throw new Boom("one");
					return s.input;
				},
				settle: true,
			},
		});
		const snaps: SnapshotData[] = [];
		await p.run([0, 1], { onSnapshot: (s) => void snaps.push(s) });
		const mid = snaps.find(
			(s) =>
				s.state["items/~1"] !== undefined && typeof s.state.items === "number",
		);
		expect(mid?.state["items/~1"]).toEqual({
			ok: false,
			error: { name: "Boom", message: "one" },
		});
		expect(mid?.state["items/~0"]).toEqual({ ok: true, value: 0 });
		expect(await p.resume(JSON.parse(JSON.stringify(mid)))).toEqual([
			{ ok: true, value: 0 },
			{ ok: false, error: { name: "Boom", message: "one" } },
		]);
	});

	test("replace by template applies to every item; a concrete path to one", async () => {
		const sub = pipe<number, number>("sub")({ x: (s) => s.input + 1 });
		const p = pipe<number[]>("rep")(
			{
				items: { map: (s) => s.input, run: (s: { input: number }) => s.input },
			},
			{ nested: { map: (s) => s.input, run: sub } },
		);
		expect(
			await p.runFrom(
				"nested",
				{ input: [1, 2], items: [] },
				{
					replace: { "nested/~/x": (s: { input: number }) => s.input * 100 },
				},
			),
		).toEqual([100, 200]);
		const out = await p.run([1, 2], {
			replace: {
				"items/~": (s: { input: number }) => -s.input,
				"nested/~1/x": () => 0,
			},
		});
		expect(out).toEqual([2, 0]);
		const both = new Map<string, unknown>();
		await p.run([3], {
			observers: [
				(e) => {
					if (e.type === "node:end" && e.path.startsWith("items"))
						both.set(e.path, e.status);
				},
			],
			replace: { "items/~": (s: { input: number }) => -s.input },
		});
		expect(both.get("items/~0")).toBe("ok");
		expect(() =>
			p.run([1], { replace: { "items/~/nope": () => 1 } as never }),
		).toThrow("unknown path in replace");
	});

	test("monitor and renderTree show the items", async () => {
		const p = pipe<number[]>("mon")({
			items: {
				map: (s) => s.input,
				run: (s: { input: number }) => {
					if (s.input === 3) throw new Boom("bad item");
					return s.input;
				},
				settle: true,
			},
		});
		const watch = monitor();
		await p.run([1, 2, 3], { observers: [watch], runId: "m" });
		const view = watch.get("m");
		const node = view?.root.children[0];
		expect(node?.items).toBe(3);
		expect(node?.children.map((c) => `${c.name} ${c.status}`)).toEqual([
			"~0 ok",
			"~1 ok",
			"~2 error",
		]);
		const text = renderTree(p.describe(), view);
		expect(text).toContain("items [map]  settle  ✓ ok");
		expect(text).toContain("2/3");
		expect(text).toContain("~2  ✗ error");
		expect(text).not.toContain("~0");
		expect(toMermaid(p.describe(), view)).toContain('n1["items<br/>ok');
		expect(toMermaid(p.describe(), view)).toContain("2/3");
		expect(renderTree(p.describe())).toBe(
			"mon\n└─ items [map]  settle\n   └─ ~",
		);
	});

	test("describe has the template child; the version includes the map", () => {
		const a = pipe.sync<number[]>("v")({
			items: { map: (s) => s.input, run: (s: { input: number }) => s.input },
		});
		const b = pipe.sync<number[]>("v")({ items: (s) => s.input });
		const d = a.describe().children[0];
		expect(d?.kind).toBe("map");
		expect(d?.children.map((c) => [c.name, c.path])).toEqual([
			["~", "items/~"],
		]);
		const versionOf = (p: { run(i: number[], o: object): unknown }) => {
			let v = "";
			p.run([1], {
				onSnapshot: (s: SnapshotData) => {
					v = s.version;
				},
			});
			return v;
		};
		expect(versionOf(a)).not.toBe(versionOf(b));
	});

	test("ctx.index is absent outside a map", async () => {
		let index: number | undefined = -1;
		await pipe<number>("noindex")({
			a: (_s, ctx) => {
				index = ctx.index;
			},
		}).run(1);
		expect(index).toBeUndefined();
	});

	test("declaration errors", () => {
		expect(() =>
			// @ts-expect-error map needs run
			pipe<number[]>("e1")({ items: { map: (s) => s.input } }),
		).toThrow("map needs run");
		expect(() =>
			pipe<number[]>("e2")({
				// @ts-expect-error settle is true
				items: {
					map: (s) => s.input,
					run: (s: { input: number }) => s.input,
					settle: false,
				},
			}),
		).toThrow("settle accepts only true");
		expect(() =>
			pipe<number[]>("e3")({
				items: {
					map: (s) => s.input,
					run: (s: { input: number }) => s.input,
					concurrency: 0,
				},
			}),
		).toThrow("concurrency must be an integer >= 1");
	});
});

describe("map in JSON", () => {
	const registry = {
		functions: {
			double: (n: number) => n * 2,
			tag: (v: { n: number; t: string }) => `${v.t}:${v.n}`,
		},
		pipes: {
			sub: pipe<number, number>("sub")({ x: (s) => s.input + 1 }),
		},
	};

	test("fromJSON runs it, with $input as the item and $parent as the state around the map", async () => {
		const spec: PipeSpec = {
			name: "json-map",
			mode: "async",
			stages: [
				{ t: { value: "T" } },
				{
					doubled: {
						map: "$input.list",
						run: { use: "double", from: "$input" },
						concurrency: 2,
					},
				},
				{
					tagged: {
						map: "$input.list",
						run: { use: "tag", from: { n: "$input", t: "$parent.t" } },
					},
				},
				{
					viaPipe: {
						map: "$input.list",
						run: { pipe: "sub" },
						settle: true,
					},
				},
			],
		};
		const p = fromJSON(spec, registry);
		const out = await p.run({ list: [1, 2] });
		expect(out).toEqual([
			{ ok: true, value: 2 },
			{ ok: true, value: 3 },
		]);
		expect(p.toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
		const again = fromJSON(p.toJSON(), registry);
		expect(await again.run({ list: [3] })).toEqual([{ ok: true, value: 4 }]);
	});

	test("validation: map path, run, concurrency in sync, settle", async () => {
		const { validateSpec } = await import("../spec/validate");
		const issues = validateSpec(
			{
				name: "bad",
				mode: "sync",
				stages: [
					{
						a: {
							map: "$nope",
							run: { use: "double" },
							concurrency: 2,
							settle: false,
						},
					},
					{ b: { map: "$input" } },
					{ c: { map: "$input", run: { use: "double", from: "$a" } } },
				],
			},
			registry,
		);
		expect(issues.map((i) => [i.code, i.pointer])).toEqual([
			["unknown_path", "/stages/0/a/map"],
			["invalid_policy", "/stages/0/a/concurrency"],
			["invalid_policy", "/stages/0/a/settle"],
			["invalid_shape", "/stages/1/b"],
			["unknown_path", "/stages/2/c/run/from"],
		]);
	});

	test("a map with a TypeScript selector is opaque in toJSON", () => {
		const p = pipe<number[]>("opaque")({
			items: { map: (s) => s.input, run: (s: { input: number }) => s.input },
		});
		expect(p.toJSON().stages[0]).toEqual({
			items: { opaque: "map", path: "items", reason: "map" },
		});
	});
});
