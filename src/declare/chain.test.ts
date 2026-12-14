/**
 * The runtime of pipe.pipe(...stages): the chained pipe is the pipe declared flat in one call (same version,
 * same spec, interchangeable snapshots), the pipe it continues is left as it is, and it runs, mounts, resumes
 * and draws like any other pipe. Layer: declare (tests).
 */
import { describe, expect, test } from "bun:test";
import { fromJSON, pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";
import type { SnapshotData } from "../domain/snapshot";
import { versionOf } from "../domain/version";
import { monitor, renderTree } from "../observe";
import type { PipeEvent, PipeSpec, UntypedPipe } from "../types";
import { compiledOf, isPipe } from "./pipe";

// Builds pipes from arrays of stages and invalid links on purpose: no static types here.
type Loose = UntypedPipe & { pipe(...stages: unknown[]): Loose };
const loose = pipe as unknown as ((
	name: string,
	options?: unknown,
) => (...stages: unknown[]) => Loose) & {
	sync: (name: string) => (...stages: unknown[]) => Loose;
};

/** Stages s{from}..s{to - 1}, each adding 1 to the previous one (s0 reads the input). */
const counting = (from: number, to: number, ran: string[] = []) =>
	Array.from({ length: to - from }, (_, i) => {
		const n = from + i;
		return {
			[`s${n}`]: (s: Record<string, number>) => {
				ran.push(`s${n}`);
				return n === 0 ? s.input : (s[`s${n - 1}`] ?? 0) + 1;
			},
		};
	});

function declarationOf(fn: () => unknown) {
	try {
		fn();
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "declaration")
			return error.details;
		throw error;
	}
	throw new Error("did not throw");
}

/** The snapshot a pipe is suspended with at its wait. */
async function suspended(p: { run(input: number): unknown }) {
	try {
		await p.run(5);
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "suspended")
			return error.details.snapshot;
		throw error;
	}
	throw new Error("the pipe did not suspend");
}

const approval = { wait: { validate: (raw: unknown) => Number(raw) } };

describe("pipe.pipe(...stages)", () => {
	test("gives a new frozen pipe and leaves the prefix as it was", async () => {
		const prefix = pipe<number>("order")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a * 2 },
		);
		const before = prefix.describe();
		const json = JSON.stringify(prefix);
		const chained = prefix.pipe({ c: (s) => s.b + 1 });
		expect(chained).not.toBe(prefix);
		expect(isPipe(chained)).toBe(true);
		expect(Object.isFrozen(chained)).toBe(true);
		expect(chained.name).toBe("order");
		expect(chained.mode).toBe("async");
		expect(await chained.run(1)).toBe(5);
		expect(prefix.describe()).toBe(before);
		expect(prefix.describe().children.map((n) => n.name)).toEqual(["a", "b"]);
		expect(JSON.stringify(prefix)).toBe(json);
		expect(await prefix.run(1)).toBe(4);
		expect("then" in chained).toBe(false);
		expect("then" in prefix).toBe(false);
	});

	test("is the flat pipe: same version, same spec, same JSON", () => {
		const flat = loose("p")(...counting(0, 5));
		const chained = loose("p")(...counting(0, 2))
			.pipe(...counting(2, 4))
			.pipe(...counting(4, 5));
		expect(versionOf(compiledOf(chained))).toBe(versionOf(compiledOf(flat)));
		expect(chained.toJSON()).toEqual(flat.toJSON());
		expect(JSON.stringify(chained)).toBe(JSON.stringify(flat));
		expect(chained.describe()).toEqual(flat.describe());
	});

	test("snapshots of the flat form resume in the chained form and the other way round", async () => {
		const flat = pipe<number>("w")(
			{ charge: (s) => s.input * 2 },
			{ approval },
			{ total: (s) => s.charge + s.approval },
		);
		const ran: string[] = [];
		const chained = pipe<number>("w")({
			charge: (s) => {
				ran.push("charge");
				return s.input * 2;
			},
		}).pipe({ approval }, { total: (s) => s.charge + s.approval });
		const fromFlat = await suspended(flat);
		expect(
			await chained.resume(fromFlat as never, { signals: { approval: 1 } }),
		).toBe(11);
		expect(ran).toEqual([]);
		const fromChained = await suspended(chained);
		expect(
			await flat.resume(fromChained as never, { signals: { approval: 2 } }),
		).toBe(12);
	});

	test("a stage refused in the link has the path of the flat pipe", () => {
		const twelve = loose("p")(...counting(0, 12));
		expect(declarationOf(() => twelve.pipe({}))).toMatchObject({
			code: "stage-keys",
			path: "#13",
			pipe: "p",
		});
		expect(
			declarationOf(() => twelve.pipe({ x: () => 1 }, { y: 1 })),
		).toMatchObject({ code: "invalid-node", path: "y" });
		expect(declarationOf(() => twelve.pipe({ s3: () => 1 }))).toMatchObject({
			code: "duplicate-name",
			path: "s3",
		});
		expect(
			declarationOf(() =>
				twelve.pipe({ parallel: { x: () => 1, s0: () => 2 } }),
			),
		).toMatchObject({ code: "duplicate-name", path: "s0" });
		expect(declarationOf(() => twelve.pipe())).toMatchObject({
			code: "empty-pipe",
			pipe: "p",
		});
	});

	test("keeps the manual version and the migrations", async () => {
		const v1 = pipe<number>("m", { version: "1" })(
			{ charge: (s) => s.input * 2 },
			{ approval },
			{ total: (s) => s.charge + s.approval },
		);
		const migrated: string[] = [];
		const v2 = pipe<number>("m", {
			version: "2",
			migrate: {
				"1": (s) => {
					migrated.push(s.version);
					const { charge, ...rest } = s.state;
					return {
						...s,
						version: "2",
						state: { ...rest, amount: charge },
						trail: s.trail.map((t) =>
							t.path === "charge" ? { ...t, path: "amount" } : t,
						),
					};
				},
			},
		})({ amount: (s) => s.input * 2 }).pipe(
			{ approval },
			{ total: (s) => s.amount + s.approval },
		);
		expect(versionOf(compiledOf(v2))).toBe("2");
		expect(v2.toJSON()).toMatchObject({ version: "2" });
		const snapshot = await suspended(v1);
		expect(
			await v2.resume(snapshot as never, { signals: { approval: 1 } }),
		).toBe(11);
		expect(migrated).toEqual(["1"]);
	});

	test("a sync pipe gives a sync pipe, with the checks of sync", () => {
		const chained = pipe
			.sync<number>("s")({ a: (s) => s.input + 1 })
			.pipe({ b: (s) => s.a * 10 });
		expect(chained.mode).toBe("sync");
		expect(chained.run(1)).toBe(20);
		expect(
			declarationOf(() =>
				loose
					.sync("s")({ a: () => 1 })
					.pipe({ b: { run: () => 1, timeout: 5 } }),
			).code,
		).toBe("sync-timeout");
	});

	test("a pipe from fromJSON continues too, keeping its registered names", async () => {
		const spec: PipeSpec = {
			name: "j",
			version: "9",
			stages: [{ a: { use: "double", from: "$input" } }],
		};
		const registry = { functions: { double: (n: unknown) => Number(n) * 2 } };
		const built = fromJSON(spec, registry);
		const chained = (built as unknown as Loose).pipe({
			b: (s: { a: number }) => s.a + 1,
		});
		expect(await chained.run(3)).toBe(7);
		expect(chained.toJSON()).toMatchObject({
			version: "9",
			stages: [{ a: { use: "double" } }, { b: {} }],
		});
		expect(built.toJSON()).toEqual({
			format: "esteira-spec/1",
			...spec,
			mode: "async",
		});
	});

	test("a chained pipe mounts as a node, with from and directly", async () => {
		const inner = pipe<number>("inner")({ a: (s) => s.input + 1 }).pipe({
			b: (s) => s.a * 2,
		});
		// Given directly, a pipe gets the state as its entry.
		const ofState = pipe<{ input: number }>("of-state")({
			a: (s) => s.input.input + 1,
		}).pipe({ b: (s) => s.a * 2 });
		const outer = pipe<number>("outer")(
			{ x: { pipe: inner, from: (s) => s.input } },
			{ y: ofState },
			{ z: (s) => [s.x, s.y] },
		);
		expect(await outer.run(1)).toEqual([4, 4]);
		expect(outer.toJSON().stages).toHaveLength(3);
	});

	test("continues the stages as declared: a stage mutated afterwards changes neither pipe", async () => {
		const first: Record<string, unknown> = {
			a: (s: { input: number }) => s.input + 1,
		};
		const node: Record<string, unknown> = {
			run: (s: { a: number }) => s.a * 2,
		};
		const group = { parallel: { c: (s: { b: number }) => s.b + 1 } };
		const prefix = loose("mutated")(first, { b: node }, group);
		first.a = () => 100;
		node.run = () => 200;
		group.parallel.c = () => 300;
		const chained = prefix.pipe({ d: (s: { c: number }) => s.c * 10 });
		expect(await prefix.run(1)).toEqual({ c: 5 });
		expect(await chained.run(1)).toBe(50);
		delete first.a;
		first.z = () => 0;
		delete node.run;
		expect(await prefix.pipe({ d: (s: { c: number }) => s.c }).run(1)).toBe(5);
		expect(chained.toJSON()).toEqual(
			loose("mutated")(
				{ a: () => 0 },
				{ b: { run: () => 0 } },
				{ parallel: { c: () => 0 } },
				{ d: () => 0 },
			).toJSON(),
		);
	});

	test("a pipe mounted after a stage of it was mutated runs as declared", async () => {
		const node: Record<string, unknown> = {
			run: (s: { input: number }) => s.input + 1,
		};
		const inner = loose("inner")({ a: node });
		node.run = () => 100;
		expect(
			await loose("outer")({
				x: { pipe: inner, from: (s: { input: number }) => s.input },
			}).run(1),
		).toBe(2);
	});

	test("24 chained stages run, emit events, draw and resume mid-way", async () => {
		let fail = true;
		const ran: string[] = [];
		const flaky = {
			s12: (s: Record<string, number>) => {
				ran.push("s12");
				if (fail) throw new Error("s12 is down");
				return (s.s11 ?? 0) + 1;
			},
		};
		const long = loose("long")(...counting(0, 12, ran)).pipe(
			flaky,
			...counting(13, 24, ran),
		);
		expect(long.describe().children).toHaveLength(24);
		const events: PipeEvent[] = [];
		const watch = monitor();
		let last: SnapshotData | undefined;
		const error = await Promise.resolve(
			long.run(0, {
				runId: "r1",
				observers: [(e) => events.push(e), watch],
				onSnapshot: (s) => {
					last = s;
				},
			}),
		).catch((e: unknown) => e);
		expect(String(error)).toContain("s12 is down");
		expect(failureOf(error)?.path).toBe("s12");
		expect(events.filter((e) => e.type === "node:end")).toHaveLength(13);
		const tree = renderTree(long.describe(), watch.get("r1"));
		expect(tree).toContain("s23");
		expect(tree.split("\n").length).toBeGreaterThan(24);
		expect(last?.at).toBe("s12");

		fail = false;
		ran.length = 0;
		const stored = JSON.parse(JSON.stringify(last)) as SnapshotData;
		expect(await Promise.resolve(long.resume(stored as never))).toBe(23);
		expect(ran[0]).toBe("s12");
		expect(ran).toHaveLength(12);
	});
});
