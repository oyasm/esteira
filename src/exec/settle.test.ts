import { describe, expect, test } from "bun:test";
import { fromJSON, pipe } from "../compose";
import { codec } from "../declare/nodes";
import { type EsteiraError, failureOf } from "../domain/errors";
import type { PipeEvent, SnapshotData } from "../types";

class Boom extends Error {
	override name = "Boom";
}

function recorder() {
	const events: PipeEvent[] = [];
	const ends = () =>
		events.flatMap((e) =>
			e.type === "node:end" ? [`${e.path} ${e.status}`] : [],
		);
	return { observer: (e: PipeEvent) => events.push(e), events, ends };
}

describe("parallel with settle", () => {
	test("each branch enters the state as an outcome; a failure does not abort the siblings", async () => {
		let aborted = false;
		const p = pipe<number>("settle")(
			{
				parallel: {
					a: (s) => s.input + 1,
					b: () => {
						throw new Boom("no b");
					},
					c: async (s, ctx) => {
						await new Promise((r) => setTimeout(r, 5));
						aborted = ctx.signal.aborted;
						return String(s.input);
					},
				},
				settle: true,
			},
			{ out: (s) => [s.a, s.b, s.c] },
		);
		const rec = recorder();
		const out = (await p.run(1, { observers: [rec.observer] })) as {
			ok: boolean;
			value?: unknown;
			error?: unknown;
		}[];
		expect(out[0]).toEqual({ ok: true, value: 2 });
		expect(out[1]?.ok).toBe(false);
		expect(out[1]?.error).toBeInstanceOf(Boom);
		expect(out[2]).toEqual({ ok: true, value: "1" });
		expect(aborted).toBe(false);
		expect(rec.ends().sort()).toEqual(
			["(a+b+c) ok", "a ok", "b error", "c ok", "out ok"].sort(),
		);
		const end = rec.events.find((e) => e.type === "run:end");
		expect(end?.type === "run:end" && end.status).toBe("ok");
	});

	test("concurrency still limits the branches", async () => {
		let running = 0;
		let most = 0;
		const branch = async () => {
			running++;
			most = Math.max(most, running);
			await new Promise((r) => setTimeout(r, 2));
			running--;
			throw new Boom("x");
		};
		const p = pipe<number>("limit")({
			parallel: { a: branch, b: branch, c: branch },
			concurrency: 2,
			settle: true,
		});
		const out = (await p.run(0)) as Record<string, { ok: boolean }>;
		expect(most).toBe(2);
		expect(Object.values(out).every((o) => o.ok === false)).toBe(true);
	});

	test("an abort of the run still fails it", async () => {
		const ac = new AbortController();
		const p = pipe<number>("abort")({
			parallel: {
				a: (_s, ctx) =>
					new Promise((_r, reject) =>
						ctx.signal.addEventListener("abort", () =>
							reject(ctx.signal.reason),
						),
					),
			},
			settle: true,
		});
		const run = p.run(0, { signal: ac.signal });
		ac.abort(new Boom("stop"));
		await expect(run).rejects.toBeInstanceOf(Boom);
	});

	test("sync: branches run in order and settle", () => {
		const p = pipe.sync<number>("sync")(
			{
				parallel: {
					a: () => {
						throw new Boom("a");
					},
					b: (s) => s.input * 2,
				},
				settle: true,
			},
			{ out: (s) => (s.a.ok ? 0 : s.b.ok ? s.b.value : -1) },
		);
		expect(p.run(4)).toBe(8);
	});

	test("a skipped when branch settles ok with undefined", async () => {
		const p = pipe<number>("when")({
			parallel: { a: { when: () => false, run: () => 1 } },
			settle: true,
		});
		expect(await p.run(0)).toEqual({ a: { ok: true, value: undefined } });
	});

	test("snapshots store the failure as { name, message }; resume restores it, rerun runs it again", async () => {
		let fail = true;
		let calls = 0;
		const make = () =>
			pipe<number>("snap")(
				{
					parallel: {
						a: (s) => s.input + 1,
						b: () => {
							calls++;
							if (fail) throw new Boom("down");
							return "up";
						},
					},
					settle: true,
				},
				{ out: (s) => ({ a: s.a, b: s.b.ok ? s.b.value : "failed" }) },
			);
		const snaps: SnapshotData[] = [];
		await make().run(1, { onSnapshot: (s) => void snaps.push(s) });
		const afterGroup = snaps.find((s) => s.at === "out");
		if (!afterGroup) throw new Error("no snapshot at out");
		expect(afterGroup.state.b).toEqual({
			ok: false,
			error: { name: "Boom", message: "down" },
		});
		expect(afterGroup.state.a).toEqual({ ok: true, value: 2 });
		const json = JSON.parse(JSON.stringify(afterGroup));
		fail = false;
		calls = 0;
		const rec = recorder();
		expect(await make().resume(json, { observers: [rec.observer] })).toEqual({
			a: { ok: true, value: 2 },
			b: "failed",
		});
		expect(calls).toBe(0);
		expect(rec.ends()).toContain("b restored");
		expect(await make().resume(json, { rerun: ["b"] })).toEqual({
			a: { ok: true, value: 2 },
			b: "up",
		});
		expect(calls).toBe(1);
	});

	test("the restored failure keeps its stored form", async () => {
		const p = pipe<number>("keep")({
			parallel: { b: () => Promise.reject(new Boom("x")) },
			settle: true,
		});
		const snaps: SnapshotData[] = [];
		await p.run(0, { onSnapshot: (s) => void snaps.push(s) });
		const last = snaps.at(-1);
		if (!last) throw new Error("no snapshot");
		expect(await p.resume(last as never)).toEqual({
			b: { ok: false, error: { name: "Boom", message: "x" } },
		});
	});

	test("a codec applies to the value inside the outcome", async () => {
		const date = codec(
			(d: Date) => d.toISOString(),
			(iso: string) => new Date(iso),
		);
		const p = pipe<number>("codec")(
			{
				parallel: { at: { run: () => new Date(0), codec: date } },
				settle: true,
			},
			{ out: (s) => (s.at.ok ? s.at.value.getTime() : -1) },
		);
		const snaps: SnapshotData[] = [];
		await p.run(0, { onSnapshot: (s) => void snaps.push(s) });
		const first = snaps[0];
		if (!first) throw new Error("no snapshot");
		expect(first.state.at).toEqual({
			ok: true,
			value: "1970-01-01T00:00:00.000Z",
		});
		expect(await p.resume(JSON.parse(JSON.stringify(first)))).toBe(0);
	});

	test("rerun with an unknown path rejects", async () => {
		const p = pipe<number>("bad")({ a: (s) => s.input });
		const snaps: SnapshotData[] = [];
		await p.run(0, { onSnapshot: (s) => void snaps.push(s) });
		await expect(
			p.resume(snaps[0] as never, { rerun: ["nope" as never] }),
		).rejects.toBeInstanceOf(TypeError);
	});

	test("a malformed outcome in a snapshot is a shape mismatch", async () => {
		const p = pipe<number>("shape")({
			parallel: { a: (s) => s.input },
			settle: true,
		});
		const snaps: SnapshotData[] = [];
		await p.run(0, { onSnapshot: (s) => void snaps.push(s) });
		const snap = { ...snaps[0], state: { a: 1 } };
		const error = (await p
			.resume(snap as never)
			.catch((e: unknown) => e)) as EsteiraError<"snapshot-mismatch">;
		expect(error.code).toBe("snapshot-mismatch");
		expect(error.details).toEqual({ reason: "shape", path: "a" });
		expect(failureOf(error)?.phase).toBe("snapshot");
	});

	test("describe and version carry settle", () => {
		const settled = pipe.sync<number>("v")({
			parallel: { a: (s) => s.input },
			settle: true,
		});
		const plain = pipe.sync<number>("v")({ parallel: { a: (s) => s.input } });
		expect(settled.describe().children[0]?.policy).toEqual({ settle: true });
		const versionOf = (p: typeof plain | typeof settled) => {
			let version = "";
			p.run(0, {
				onSnapshot: (s) => {
					version = s.version;
				},
			});
			return version;
		};
		expect(versionOf(settled)).not.toBe(versionOf(plain));
	});

	test("settle accepts only true, in TypeScript and JSON", () => {
		expect(() =>
			pipe<number>("bad")({
				parallel: { a: (s) => s.input },
				// @ts-expect-error settle is true or absent
				settle: false,
			}),
		).toThrow("settle accepts only true");
	});

	test("JSON: settle round-trips", async () => {
		const spec = {
			name: "json",
			mode: "async" as const,
			stages: [
				{
					parallel: { a: { use: "inc" }, b: { use: "boom" } },
					settle: true as const,
				},
			],
		};
		const p = fromJSON(spec, {
			functions: {
				inc: (s: { input: number }) => s.input + 1,
				boom: () => {
					throw new Boom("j");
				},
			},
		});
		expect(p.toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
		const out = (await p.run(1)) as Record<
			string,
			{ ok: boolean; value?: unknown }
		>;
		expect(out.a).toEqual({ ok: true, value: 2 });
		expect(out.b?.ok).toBe(false);
	});
});
