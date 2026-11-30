import { describe, expect, test } from "bun:test";
import { pipe, prepare } from "../compose";
import { codec } from "../declare/nodes";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import { versionOf } from "../domain/version";
import { execute } from "../exec/driver-async";
import type { Checkpoint, Sink } from "../exec/hooks";
import type { PipeEvent, SnapshotData } from "../types";
import { buildSnapshot, createCheckpoint, isExcluded } from "./snapshot";

function deferred<T = unknown>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function rejection(promise: unknown): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("did not reject");
}

/** Runs p with onSnapshot collecting snapshots and a sink recording events. */
function runWith(
	p: object,
	input: unknown,
	options: Record<string, unknown> = {},
) {
	const snapshots: SnapshotData[] = [];
	const events: (PipeEvent & { input?: unknown; output?: unknown })[] = [];
	const sink: Sink = {
		emit(event, values) {
			events.push({ ...event, ...values });
		},
	};
	const opts = {
		onSnapshot: (s: SnapshotData) => {
			snapshots.push(s);
		},
		...options,
	};
	const c = compiledOf(p as never);
	const result = execute(c, input, opts, prepare(c, opts, { sink }));
	return { result, snapshots, events };
}

describe("createCheckpoint", () => {
	test("no onSnapshot, no checkpoint", () => {
		const p = pipe<number>("p")({ a: (s) => s.input });
		expect(createCheckpoint(compiledOf(p), {})).toBeUndefined();
		expect(createCheckpoint(compiledOf(p), undefined)).toBeUndefined();
	});

	test("onSnapshot is called after each completed step with pipe, version, runId, input, at and state", async () => {
		const p = pipe<number>("p")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a * 2 },
			{ c: (s) => s.b + 1 },
		);
		const snapshots: SnapshotData[] = [];
		expect(
			await p.run(1, {
				runId: "r-1",
				onSnapshot: (s) => {
					snapshots.push(s as SnapshotData);
				},
			}),
		).toBe(5);
		expect(snapshots.map((s) => s.at)).toEqual(["b", "c", null]);
		expect(snapshots[2]).toEqual({
			format: "esteira-snapshot/2",
			pipe: "p",
			version: versionOf(compiledOf(p)),
			runId: "r-1",
			input: 1,
			at: null,
			state: { a: 2, b: 4, c: 5 },
			trail: [
				expect.objectContaining({ path: "a", status: "ok", attempts: 1 }),
				expect.objectContaining({ path: "b", status: "ok" }),
				expect.objectContaining({ path: "c", status: "ok" }),
			],
		});
		expect(snapshots[0]?.state).toEqual({ a: 2 });
	});

	test("state keeps outputs of nested pipes by path, at every level", async () => {
		const inner = pipe<number, number>("inner")(
			{ raw: (s) => s.input * 10 },
			{ profile: (s) => s.raw + 1 },
		);
		const p = pipe<number>("p")(
			{ profile: { pipe: inner, from: (s) => s.input } },
			{ done: (s) => s.profile },
		);
		const { result, snapshots } = runWith(p, 2);
		await result;
		expect(snapshots.map((s) => [s.at, Object.keys(s.state)])).toEqual([
			["profile", ["profile/raw"]],
			["profile", ["profile/raw", "profile/profile"]],
			["done", ["profile/raw", "profile/profile", "profile"]],
			[null, ["profile/raw", "profile/profile", "profile", "done"]],
		]);
		expect(snapshots.at(-1)?.state).toEqual({
			"profile/raw": 20,
			"profile/profile": 21,
			profile: 21,
			done: 21,
		});
	});

	test("state keeps strategy case outputs under step:case paths", async () => {
		const pay = pipe<number, string>("pay")(
			{ auth: (s) => `tk${s.input}` },
			{ capture: (s) => `ok:${s.auth}` },
		);
		const p = pipe<{ m: "pix" | "card" }>("p")({
			payment: {
				strategy: (s) => s.input.m,
				cases: { pix: () => "pix", card: { pipe: pay, from: () => 7 } },
			},
		});
		const { result, snapshots } = runWith(p, { m: "card" });
		expect(await result).toBe("ok:tk7");
		const last = snapshots.at(-1) as SnapshotData;
		expect(last.state).toEqual({
			"payment:card/auth": "tk7",
			"payment:card/capture": "ok:tk7",
			payment: "ok:tk7",
		});
		// The unchosen case (skipped) and the case node itself are not in the trail.
		expect(last.trail.map((e) => `${e.path} ${e.status}`)).toEqual([
			"payment:card/auth ok",
			"payment:card/capture ok",
			"payment ok",
		]);
	});

	test("the parallel group is never in state; at points to the first branch while the group runs", async () => {
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{ parallel: { x: (s) => s.a + 1, y: (s) => s.a + 2 } },
			{ z: (s) => s.x + s.y },
		);
		const { result, snapshots } = runWith(p, 1);
		expect(await result).toBe(5);
		expect(snapshots.map((s) => s.at)).toEqual(["x", "x", "z", null]);
		for (const s of snapshots)
			expect(Object.keys(s.state)).not.toContain("(x+y)");
		expect(snapshots.at(-1)?.state).toEqual({ a: 1, x: 2, y: 3, z: 5 });
	});

	test("onSnapshot is awaited before the next step", async () => {
		const gate = deferred();
		let ran = false;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: (s) => {
					ran = true;
					return s.a;
				},
			},
		);
		let calls = 0;
		const result = p.run(1, {
			onSnapshot: () => {
				calls++;
				return calls === 1 ? gate.promise : undefined;
			},
		});
		await tick();
		expect(ran).toBe(false);
		gate.resolve(undefined);
		expect(await result).toBe(1);
		expect(ran).toBe(true);
	});

	test("onSnapshot calls never overlap, even from parallel branches", async () => {
		let active = 0;
		let max = 0;
		const p = pipe<number>("p")({
			parallel: {
				a: async () => 1,
				b: async () => 2,
				c: async () => 3,
			},
		});
		await p.run(1, {
			onSnapshot: async () => {
				active++;
				max = Math.max(max, active);
				await tick();
				active--;
			},
		});
		expect(max).toBe(1);
	});

	test("encode converts Date and Map so the snapshot survives JSON.stringify/parse", async () => {
		const p = pipe<number>("p")(
			{
				at: {
					run: () => new Date(0),
					codec: codec(
						(v: Date) => v.toISOString(),
						(x: string) => new Date(x),
					),
				},
			},
			{
				m: {
					run: () => new Map([["k", 1]]),
					encode: (v: Map<string, number>) => [...v],
					decode: (x: [string, number][]) => new Map(x),
				},
			},
		);
		const { result, snapshots } = runWith(p, 1);
		await result;
		const last = snapshots.at(-1) as SnapshotData;
		expect(last.state).toEqual({
			at: "1970-01-01T00:00:00.000Z",
			m: [["k", 1]],
		});
		expect(JSON.parse(JSON.stringify(last))).toEqual(last);
	});

	test("encode runs once per output across snapshots", async () => {
		let encodes = 0;
		const p = pipe<number>("p")(
			{
				a: {
					run: () => ({ v: 1 }),
					encode: (v: { v: number }) => {
						encodes++;
						return v.v;
					},
					decode: (v: number) => ({ v }),
				},
			},
			{ b: () => 1 },
			{ c: () => 2 },
		);
		const { result, snapshots } = runWith(p, 1);
		await result;
		expect(snapshots).toHaveLength(3);
		expect(encodes).toBe(1);
	});

	test("snapshot: false leaves the step and its descendants out of state, and onSnapshot still runs after it", async () => {
		const inner = pipe<number, number>("inner")({ x: (s) => s.input + 1 });
		const p = pipe<number>("p")(
			{ a: { run: (s) => s.input, snapshot: false } },
			{ n: { run: { pipe: inner, from: (s) => s.a }, snapshot: false } },
			{ b: (s) => s.n },
		);
		const { result, snapshots } = runWith(p, 1);
		await result;
		expect(snapshots.map((s) => s.at)).toEqual(["n", "n", "b", null]);
		expect(snapshots.at(-1)?.state).toEqual({ b: 2 });
		expect(isExcluded(compiledOf(p), "n/x")).toBe(true);
		expect(isExcluded(compiledOf(p), "b")).toBe(false);
	});

	test("a step that returns undefined is absent from state but present in trail as ok", async () => {
		const p = pipe<number>("p")({ send: () => undefined }, { b: () => 1 });
		const { result, snapshots } = runWith(p, 1);
		await result;
		const last = snapshots.at(-1) as SnapshotData;
		expect(Object.hasOwn(last.state, "send")).toBe(false);
		expect(last.trail.map((e) => `${e.path} ${e.status}`)).toEqual([
			"send ok",
			"b ok",
		]);
	});

	test("trail drops skipped cases and outputs discarded by a parent retry", async () => {
		let tries = 0;
		const inner = pipe<number, number>("inner")(
			{ x: (s) => s.input },
			{
				y: (s) => {
					tries++;
					if (tries === 1) throw new Error("again");
					return s.x;
				},
			},
		);
		const p = pipe<number>("p")(
			{
				n: {
					run: { pipe: inner, from: (s) => s.input },
					retry: { times: 1 },
				},
			},
			{
				pick: {
					strategy: (): "a" | "b" => "a",
					cases: { a: () => 1, b: () => 2 },
				},
			},
		);
		// Manual checkpoint point: an entry whose path is not in outputs is dropped.
		const c = compiledOf(p);
		const point: Checkpoint = {
			runId: "r",
			pipe: c,
			input: 1,
			completed: "n/x",
			outputs: new Map([["n/x", 1]]),
			trail: [
				{ path: "n/x", status: "ok", duration: 0, attempts: 1 },
				{ path: "n/y", status: "error", duration: 0, attempts: 1 },
				{ path: "pick:b", status: "skipped", duration: 0, attempts: 0 },
				{ path: "gone", status: "ok", duration: 0, attempts: 1 },
			],
		};
		expect(buildSnapshot(c, point, new Map()).trail.map((e) => e.path)).toEqual(
			["n/x", "n/y"],
		);
		const { result, snapshots } = runWith(p, 1);
		await result;
		const paths = (snapshots.at(-1) as SnapshotData).trail.map(
			(e) => `${e.path} ${e.status}`,
		);
		expect(paths).toEqual([
			"n/x ok",
			"n/y error",
			"n/x ok",
			"n/y ok",
			"n ok",
			"pick ok",
		]);
	});

	test("snapshots hold plain values even with capture off", async () => {
		const p = pipe<string>("p")({ secret: (s) => `key:${s.input}` });
		const snapshots: SnapshotData[] = [];
		await p.run("s3cr3t", {
			onSnapshot: (s) => {
				snapshots.push(s as SnapshotData);
			},
		});
		expect(snapshots[0]?.state).toEqual({ secret: "key:s3cr3t" });
	});

	test("keys of a runFrom state that are not nodes stay out of state", async () => {
		const p = pipe<number>("p")({ a: (s) => s.input }, { b: (s) => s.a + 1 });
		const snapshots: SnapshotData[] = [];
		await p.runFrom("b", { input: 1, a: 1, extra: 9 } as never, {
			onSnapshot: (s) => {
				snapshots.push(s as SnapshotData);
			},
		});
		expect(snapshots.at(-1)?.state).toEqual({ a: 1, b: 2 });
		expect(snapshots.at(-1)?.at).toBeNull();
	});

	test("encode can mask a field", async () => {
		const p = pipe<number>("p")({
			pay: {
				run: () => ({ card: "4111", last4: "1111" }),
				encode: ({ card, ...rest }: { card: string; last4: string }) => rest,
				decode: (x: { last4: string }) => ({ card: "", ...x }),
			},
		});
		const { result, snapshots } = runWith(p, 1);
		await result;
		expect(snapshots[0]?.state).toEqual({ pay: { last4: "1111" } });
	});

	test("when onSnapshot throws, the run stops before the next step and rejects with the same error", async () => {
		const boom = new Error("disk full");
		let ran = false;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: () => {
					ran = true;
				},
			},
		);
		const error = await rejection(
			p.run(1, {
				onSnapshot: () => {
					throw boom;
				},
			}),
		);
		expect(error).toBe(boom);
		expect(ran).toBe(false);
		expect(failureOf(error)).toEqual({
			pipe: "p",
			path: "a",
			attempt: 1,
			phase: "snapshot",
		});
	});

	test("failureOf gives phase snapshot and the path of the step just completed when an async onSnapshot rejects", async () => {
		const boom = new Error("x");
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a },
			{ c: (s) => s.b },
		);
		let n = 0;
		const error = await rejection(
			p.run(1, {
				onSnapshot: async () => {
					n++;
					if (n === 2) throw boom;
				},
			}),
		);
		expect(error).toBe(boom);
		expect(failureOf(error)?.phase).toBe("snapshot");
		expect(failureOf(error)?.path).toBe("b");
		expect((failureOf(error)?.snapshot as SnapshotData | undefined)?.at).toBe(
			"b",
		);
	});

	test("when encode throws, the run rejects with that error, phase snapshot, path of the encoded step", async () => {
		const boom = new Error("cannot encode");
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: {
					run: (s) => s.a,
					encode: (_: number): number => {
						throw boom;
					},
					decode: (x: number) => x,
				},
			},
			{ c: () => 1 },
		);
		const error = await rejection(p.run(1, { onSnapshot: () => {} }));
		expect(error).toBe(boom);
		expect(failureOf(error)).toMatchObject({ path: "b", phase: "snapshot" });
		expect(
			(failureOf(error)?.snapshot as SnapshotData | undefined)?.state,
		).toEqual({
			a: 1,
		});
	});

	test("failureOf(error).snapshot is the last snapshot when a step fails", async () => {
		const boom = new Error("step");
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a + 1 },
			{
				c: (): number => {
					throw boom;
				},
			},
		);
		const { result, snapshots } = runWith(p, 1);
		const error = await rejection(result);
		expect(error).toBe(boom);
		const info = failureOf(error);
		expect(info?.phase).toBe("step");
		expect(info?.path).toBe("c");
		expect(info?.snapshot).toBe(snapshots.at(-1));
		expect((info?.snapshot as SnapshotData | undefined)?.at).toBe("c");
	});

	test("failureOf(error).snapshot is absent when onSnapshot was not given", async () => {
		const boom = new Error("step");
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: (): number => {
					throw boom;
				},
			},
		);
		const error = await rejection(p.run(1));
		expect(failureOf(error)?.snapshot).toBeUndefined();
	});

	test("snapshot and state are frozen", async () => {
		const p = pipe<number>("p")({ a: (s) => s.input });
		const { result, snapshots } = runWith(p, 1);
		await result;
		const s = snapshots[0] as SnapshotData;
		expect(Object.isFrozen(s)).toBe(true);
		expect(Object.isFrozen(s.state)).toBe(true);
		expect(Object.isFrozen(s.trail)).toBe(true);
	});
});

describe("sync pipes", () => {
	test("onSnapshot is called synchronously and run returns a value", () => {
		const seen: (string | null)[] = [];
		const p = pipe.sync<number, number>("p")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a * 2 },
		);
		const out = p.run(1, {
			onSnapshot: (s) => {
				seen.push(s.at);
			},
		});
		expect(out).toBe(4);
		expect(seen).toEqual(["b", null]);
	});

	test("onSnapshot that returns a Promise throws EsteiraError sync-violation marked phase snapshot", () => {
		const p = pipe.sync<number, number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a },
		);
		let error: unknown;
		try {
			p.run(1, {
				onSnapshot: (() => Promise.resolve()) as never,
			});
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "sync-violation",
			details: { path: "a", reason: "promise" },
		});
		expect(failureOf(error)).toMatchObject({ path: "a", phase: "snapshot" });
	});

	test("onSnapshot that throws stops the run", () => {
		const boom = new Error("x");
		let ran = false;
		const p = pipe.sync<number, number>("p")(
			{ a: (s) => s.input },
			{
				b: (s) => {
					ran = true;
					return s.a;
				},
			},
		);
		expect(() =>
			p.run(1, {
				onSnapshot: () => {
					throw boom;
				},
			}),
		).toThrow(boom);
		expect(ran).toBe(false);
		expect(failureOf(boom)?.phase).toBe("snapshot");
	});
});
