import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { codec } from "../declare/nodes";
import { compiledOf } from "../declare/pipe";
import { EsteiraError } from "./errors";
import { canonical, fnv1a64, structureOf, versionOf } from "./version";

const v = (p: object) => versionOf(compiledOf(p as never));

const base = () =>
	pipe<number>("p")(
		{ a: (s) => s.input },
		{ b: (s) => s.a + 1 },
		{ c: (s) => s.b + 1 },
	);

describe("version", () => {
	test("fnv1a64 matches the reference vectors", () => {
		expect(fnv1a64("")).toBe("cbf29ce484222325");
		expect(fnv1a64("a")).toBe("af63dc4c8601ec8c");
		expect(fnv1a64("foobar")).toBe("85944171f73967e8");
	});

	test("canonical sorts keys and keeps array order", () => {
		expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(
			'{"a":[2,{"c":2,"d":1}],"b":1}',
		);
		expect(canonical({ a: undefined, b: null })).toBe('{"b":null}');
	});

	test("versionOf is stable across calls and across equal declarations", () => {
		const p = base();
		expect(v(p)).toBe(v(p));
		expect(v(base())).toBe(v(p));
	});

	test("versionOf has the 1: prefix and 16 hex digits", () => {
		expect(v(base())).toMatch(/^1:[0-9a-f]{16}$/);
	});

	test("versionOf changes when a step is added, removed, renamed or moved", () => {
		const original = v(base());
		const added = pipe<number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a + 1 },
			{ c: (s) => s.b + 1 },
			{ d: (s) => s.c },
		);
		const removed = pipe<number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a + 1 },
		);
		const renamed = pipe<number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a + 1 },
			{ z: (s) => s.b + 1 },
		);
		const moved = pipe<number>("p")(
			{ a: (s) => s.input },
			{ c: (s) => s.input },
			{ b: (s) => s.a + 1 },
		);
		const otherName = pipe<number>("q")(
			{ a: (s) => s.input },
			{ b: (s) => s.a + 1 },
			{ c: (s) => s.b + 1 },
		);
		const all = [
			original,
			v(added),
			v(removed),
			v(renamed),
			v(moved),
			v(otherName),
		];
		expect(new Set(all).size).toBe(all.length);
	});

	test("versionOf changes when a strategy gains a case or a nested pipe gains a step", () => {
		const one = pipe<{ k: "a" | "b" }>("p")({
			s: { strategy: (s) => s.input.k, cases: { a: () => 1, b: () => 2 } },
		});
		const two = pipe<{ k: "a" | "b" | "c" }>("p")({
			s: {
				strategy: (s) => s.input.k,
				cases: { a: () => 1, b: () => 2, c: () => 3 },
			},
		});
		expect(v(one)).not.toBe(v(two));
		const inner1 = pipe<number>("inner")({ x: (s) => s.input });
		const inner2 = pipe<number>("inner")(
			{ x: (s) => s.input },
			{ y: (s) => s.x },
		);
		const outer = (inner: typeof inner1 | typeof inner2) =>
			pipe<number>("p")({
				n: { pipe: inner as typeof inner1, from: (s) => s.input },
			});
		expect(v(outer(inner1))).not.toBe(v(outer(inner2)));
	});

	test("versionOf changes when a step gains encode/decode or snapshot: false", () => {
		const plain = pipe<number>("p")({ a: { run: () => new Date(0) } });
		const coded = pipe<number>("p")({
			a: {
				run: () => new Date(0),
				codec: codec(
					(d: Date) => d.getTime(),
					(n: number) => new Date(n),
				),
			},
		});
		const excluded = pipe<number>("p")({
			a: { run: () => new Date(0), snapshot: false },
		});
		expect(new Set([v(plain), v(coded), v(excluded)]).size).toBe(3);
	});

	test("versionOf does not change with retry, timeout, concurrency or capture", () => {
		const a = pipe<number>("p")(
			{ a: { run: (s) => s.input } },
			{ parallel: { x: () => 1, y: () => 2 } },
		);
		const b = pipe<number>("p")(
			{
				a: {
					run: (s) => s.input,
					retry: { times: 3, delay: 10 },
					timeout: 100,
					capture: false,
				},
			},
			{ parallel: { x: () => 1, y: () => 2 }, concurrency: 1 },
		);
		expect(v(a)).toBe(v(b));
	});

	test("versionOf does not see a changed function body", () => {
		const a = pipe<number>("p")({ a: (s) => s.input });
		const b = pipe<number>("p")({ a: (s) => s.input * 1000 });
		expect(v(a)).toBe(v(b));
	});

	test("versionOf of a sync pipe differs from the same async pipe", () => {
		const a = pipe<number>("p")({ a: (s) => s.input });
		const b = pipe.sync<number>("p")({ a: (s) => s.input });
		expect(v(a)).not.toBe(v(b));
	});

	test("structureOf puts the codec mark on the outer node only", () => {
		const inner = pipe<number>("inner")({ x: (s) => s.input });
		const p = pipe<number>("p")({
			n: {
				run: { pipe: inner, from: (s) => s.input },
				encode: (x: unknown) => x,
				decode: (x: unknown) => x,
			},
		});
		const root = structureOf(compiledOf(p)) as {
			children: { codec?: true; children: { codec?: true }[] }[];
		};
		expect(root.children[0]?.codec).toBe(true);
		expect(root.children[0]?.children[0]?.codec).toBeUndefined();
	});

	test("the modules of part 4 import nothing from node:", async () => {
		for (const path of [
			"./version.ts",
			"../persist/snapshot.ts",
			"../persist/resume.ts",
			"../spec/index.ts",
			"../spec/build.ts",
			"../spec/serialize.ts",
			"../spec/validate.ts",
		]) {
			const text = await Bun.file(new URL(path, import.meta.url)).text();
			expect(text).not.toMatch(/from\s+["']node:/);
		}
	});
});

describe("manual version", () => {
	type Snap = Parameters<ReturnType<typeof three>["resume"]>[0];
	const three = (version: string, b: (n: number) => number) =>
		pipe<number, number>("p", { version })(
			{ a: (s) => s.input },
			{ b: (s) => b(s.a) },
			{ c: (s) => s.b + 1 },
		);
	/** The snapshot taken after step a of a run of p. */
	async function afterA(p: ReturnType<typeof three>): Promise<Snap> {
		const snapshots: Snap[] = [];
		await p.run(1, { onSnapshot: (s) => void snapshots.push(s) });
		const first = snapshots[0];
		if (!first) throw new Error("no snapshot");
		return first;
	}

	test("replaces the structural hash in versionOf and in snapshots", async () => {
		const p = three("2026-11", (n) => n);
		expect(v(p)).toBe("2026-11");
		expect((await afterA(p)).version).toBe("2026-11");
		expect(v(base())).toMatch(/^1:/);
	});

	test("the same manual version resumes after the body or the order of a step changed", async () => {
		const snapshot = await afterA(three("v1", (n) => n));
		const changedBody = three("v1", (n) => n * 10);
		expect(await changedBody.resume(snapshot)).toBe(11);
		const reordered = pipe<number, number>("p", { version: "v1" })(
			{ a: (s) => s.input },
			{ x: () => 5 },
			{ b: (s) => s.a + s.x },
			{ c: (s) => s.b + 1 },
		);
		expect(await reordered.resume(snapshot as never)).toBe(7);
	});

	test("a different manual version is EsteiraError snapshot-mismatch with reason version", async () => {
		const snapshot = await afterA(three("v1", (n) => n));
		const error = await three("v2", (n) => n)
			.resume(snapshot)
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "snapshot-mismatch",
			details: { reason: "version", expected: "v2", actual: "v1" },
		});
	});

	test("a snapshot of the hashed pipe does not resume the same pipe with a manual version", async () => {
		const hashed = pipe.sync<number>("s")(
			{ a: (s) => s.input },
			{ b: (s) => s.a },
		);
		const snapshots: unknown[] = [];
		hashed.run(1, { onSnapshot: (s) => void snapshots.push(s) });
		const manual = pipe.sync<number>("s", { version: "1" })(
			{ a: (s) => s.input },
			{ b: (s) => s.a },
		);
		expect(() => manual.resume(snapshots[0] as never)).toThrow(EsteiraError);
		expect(v(manual)).toBe("1");
	});
});
