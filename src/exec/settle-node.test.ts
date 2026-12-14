/** { run, settle: true }: the outcome of the node enters the state and the run goes on. */
import { describe, expect, test } from "bun:test";
import { compiledOf } from "../declare/pipe";
import { versionOf } from "../domain/version";
import { pipe } from "../index";
import type { PipeEvent } from "../types";

const boom = () => {
	throw new Error("boom");
};

describe("settle on a node", () => {
	test("a failure enters the state as { ok: false, error } and the run goes on", async () => {
		const p = pipe<number>("collect")(
			{ a: { run: (s) => s.input * 2, settle: true } },
			{ b: { run: boom, settle: true } },
			{
				report: (s) => ({
					a: s.a.ok ? s.a.value : -1,
					b: s.b.ok ? "ok" : (s.b.error as Error).message,
				}),
			},
		);
		expect(await p.run(2)).toEqual({ a: 4, b: "boom" });
	});

	test("the node still ends error in the events", async () => {
		const events: string[] = [];
		const p = pipe("e")({ b: { run: boom, settle: true } });
		await p.run(undefined, {
			observers: [
				(e: PipeEvent) => {
					if (e.type === "node:end") events.push(`${e.path} ${e.status}`);
				},
			],
		});
		expect(events).toEqual(["b error"]);
	});

	test("works in a sync pipe, after retries, and on a when", () => {
		let calls = 0;
		const p = pipe.sync<boolean>("s")(
			{
				a: {
					run: () => {
						calls++;
						throw new Error("again");
					},
					retry: { times: 2 },
					settle: true,
				},
			},
			{ w: { when: (s) => s.input, run: boom, settle: true } },
		);
		expect(p.run(false)).toEqual({ ok: true, value: undefined });
		expect(calls).toBe(3);
		expect((p.run(true) as { ok: boolean }).ok).toBe(false);
	});

	test("an abort is not an outcome", async () => {
		const controller = new AbortController();
		const p = pipe("abort")(
			{
				a: {
					run: () => {
						controller.abort(new Error("stop"));
						return 1;
					},
					settle: true,
				},
			},
			{ b: { run: () => 2, settle: true } },
		);
		await expect(
			p.run(undefined, { signal: controller.signal }),
		).rejects.toThrow("stop");
	});

	test("the snapshot keeps the outcome and resume restores it", async () => {
		const snapshots: unknown[] = [];
		const p = pipe("snap")(
			{ b: { run: boom, settle: true } },
			{ wait: { wait: {} } },
			{ out: (s) => s.b.ok },
		);
		const started = await p.start(undefined, {
			onSnapshot: (snap) => void snapshots.push(snap),
		});
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		expect((started.snapshot.state as Record<string, unknown>).b).toEqual({
			ok: false,
			error: { name: "Error", message: "boom" },
		});
		expect(await p.resume(started.snapshot, { signals: { wait: null } })).toBe(
			false,
		);
	});

	test("settle changes the version only where it is", () => {
		const plain = pipe("v")({ a: { run: () => 1 } });
		const settled = pipe("v")({ a: { run: () => 1, settle: true } });
		expect(versionOf(compiledOf(plain))).not.toBe(
			versionOf(compiledOf(settled)),
		);
		const before = pipe("v")({ a: { run: () => 1, retry: { times: 1 } } });
		expect(versionOf(compiledOf(plain))).toBe(versionOf(compiledOf(before)));
	});

	test("settle accepts only true, and not with undo", () => {
		expect(() =>
			pipe("bad")({ a: { run: () => 1, settle: false as never } }),
		).toThrow("settle accepts only true");
		expect(() =>
			pipe("bad")({
				a: { run: () => 1, settle: true, undo: () => undefined } as never,
			}),
		).toThrow("settle and undo do not go together");
	});

	test("describe shows settle", () => {
		const p = pipe("d")({ a: { run: () => 1, settle: true } });
		expect(p.describe().children[0]?.policy).toEqual({ settle: true });
	});
});
