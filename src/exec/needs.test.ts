import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import { versionOf } from "../domain/version";
import type { PipeEvent, SnapshotData } from "../types";

class Boom extends Error {
	override name = "Boom";
}

function deferred<T = unknown>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function recorder() {
	const events: PipeEvent[] = [];
	const lines = () =>
		events.flatMap((e) => {
			if (e.type === "node:start") return [`start ${e.path}`];
			if (e.type === "node:end") return [`end ${e.path} ${e.status}`];
			return [];
		});
	return { observer: (e: PipeEvent) => events.push(e), events, lines };
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function rejection(run: Promise<unknown>): Promise<unknown> {
	try {
		await run;
	} catch (error) {
		return error;
	}
	throw new Error("expected a rejection");
}

function suspendedSnapshot(error: unknown): SnapshotData {
	if (error instanceof EsteiraError && error.code === "suspended")
		return JSON.parse(JSON.stringify(error.details.snapshot)) as SnapshotData;
	throw error;
}

describe("parallel with needs (async)", () => {
	test("a branch starts as soon as what it needs is done: C runs while the slow B still runs", async () => {
		const slow = deferred<number>();
		const log: string[] = [];
		const seen: Record<string, string[]> = {};
		const p = pipe<number>("graph")({
			parallel: {
				a: (s) => {
					log.push("a");
					return s.input + 1;
				},
				b: () => {
					log.push("b start");
					return slow.promise;
				},
				c: (s: { input: number; a: number }) => {
					log.push("c");
					seen.c = Object.keys(s).sort();
					return s.a * 10;
				},
				d: (s: { input: number; b: number }) => {
					log.push("d");
					seen.d = Object.keys(s).sort();
					return s.b * 100;
				},
			},
			needs: { c: ["a"], d: ["b"] },
		});
		const running = p.run(1);
		for (let i = 0; i < 5; i++) await tick();
		expect(log).toEqual(["a", "b start", "c"]);
		slow.resolve(3);
		expect(await running).toEqual({ a: 2, b: 3, c: 20, d: 300 });
		expect(log).toEqual(["a", "b start", "c", "d"]);
		// only what a branch needs enters its state; the others see the state before the group
		expect(seen).toEqual({ c: ["a", "input"], d: ["b", "input"] });
	});

	test("the state of a branch holds what it needs transitively, and any kind of branch gets it", async () => {
		let deployState: unknown;
		const p = pipe<number>("ci")(
			{ repo: (s) => `r${s.input}` },
			{
				parallel: {
					build: (s) => `${s.repo}:build`,
					test: (s: { build: string }) => `${s.build}:test`,
					deploy: {
						run: (s) => {
							deployState = { ...s };
							return "shipped";
						},
						retry: { times: 1 },
					},
				},
				needs: { test: ["build"], deploy: ["test"] },
			},
		);
		expect(await p.run(7)).toEqual({
			build: "r7:build",
			test: "r7:build:test",
			deploy: "shipped",
		});
		expect(deployState).toEqual({
			input: 7,
			repo: "r7",
			build: "r7:build",
			test: "r7:build:test",
		});
	});

	test("concurrency: the ready branches start in declaration order, at most limit at a time", async () => {
		const starts: string[] = [];
		let running = 0;
		let most = 0;
		const branch = (name: string) => async () => {
			starts.push(name);
			running++;
			most = Math.max(most, running);
			await tick();
			running--;
			return name;
		};
		const p = pipe<number>("limit")({
			parallel: {
				a: branch("a"),
				b: branch("b"),
				c: branch("c"),
				d: branch("d"),
			},
			needs: { b: ["a"] },
			concurrency: 1,
		});
		await p.run(0);
		// a and c are ready first; once a is done, b (declared before c) is ready and goes first
		expect(starts).toEqual(["a", "b", "c", "d"]);
		expect(most).toBe(1);

		starts.length = 0;
		most = 0;
		const two = pipe<number>("two")({
			parallel: {
				a: branch("a"),
				b: branch("b"),
				c: branch("c"),
				d: branch("d"),
			},
			needs: { a: ["d"], b: ["d"] },
			concurrency: 2,
		});
		await two.run(0);
		expect(starts).toEqual(["c", "d", "a", "b"]);
		expect(most).toBe(2);
	});

	test("without settle, a failure fails the group: what needs it is skipped, the running siblings abort", async () => {
		let aborted = false;
		const rec = recorder();
		const p = pipe<number>("fail")({
			parallel: {
				a: async () => {
					await tick();
					throw new Boom("a");
				},
				b: (s: { a: number }) => s.a,
				c: (s: { b: number }) => s.b,
				slow: (_s, ctx) =>
					new Promise((_r, reject) => {
						ctx.signal.addEventListener("abort", () => {
							aborted = true;
							reject(ctx.signal.reason);
						});
					}),
			},
			needs: { b: ["a"], c: ["b"] },
		});
		const error = await rejection(p.run(0, { observers: [rec.observer] }));
		expect(error).toBeInstanceOf(Boom);
		expect(failureOf(error)?.path).toBe("a");
		expect(aborted).toBe(true);
		const lines = rec.lines();
		expect(lines).toContain("end a error");
		expect(lines).toContain("end b skipped");
		expect(lines).toContain("end c skipped");
		expect(lines).toContain("end slow aborted");
		expect(lines).not.toContain("start b");
		expect(lines).not.toContain("start c");
	});

	test('with settle, what needs a failed branch is skipped and its outcome is EsteiraError "dependency", transitively', async () => {
		const rec = recorder();
		const ran: string[] = [];
		const p = pipe<number>("settle")({
			parallel: {
				build: (): number => {
					throw new Boom("no build");
				},
				lint: () => {
					ran.push("lint");
					return true;
				},
				test: (s: { build: Outcome<number> }) => {
					ran.push("test");
					return s.build.ok;
				},
				deploy: (s: { test: Outcome<boolean>; lint: Outcome<boolean> }) => {
					ran.push("deploy");
					return s.lint.ok;
				},
			},
			needs: { test: ["build"], deploy: ["lint", "test"] },
			settle: true,
		});
		const out = (await p.run(0, { observers: [rec.observer] })) as Record<
			string,
			{ ok: boolean; value?: unknown; error?: unknown }
		>;
		expect(ran).toEqual(["lint"]);
		expect(out.lint).toEqual({ ok: true, value: true });
		expect(out.build?.error).toBeInstanceOf(Boom);
		const test = out.test?.error;
		const deploy = out.deploy?.error;
		expect(out.test?.ok).toBe(false);
		expect(test).toBeInstanceOf(EsteiraError);
		if (!(test instanceof EsteiraError) || test.code !== "dependency")
			throw new Error("expected a dependency error");
		expect(test.details).toEqual({ path: "test", needs: ["build"] });
		expect(test.message).toBe(
			'esteira: "test" did not run because "build" did not complete',
		);
		if (!(deploy instanceof EsteiraError) || deploy.code !== "dependency")
			throw new Error("expected a dependency error");
		expect(deploy.details).toEqual({ path: "deploy", needs: ["test"] });
		const lines = rec.lines();
		expect(lines).toContain("end test skipped");
		expect(lines).toContain("end deploy skipped");
		expect(lines).not.toContain("start test");
		expect(lines).not.toContain("start deploy");
		expect(lines).toContain("end (build+lint+test+deploy) ok");
	});

	test("with settle, the dependency outcomes are kept in snapshots; resume restores them and rerun runs them", async () => {
		let fail = true;
		const calls: string[] = [];
		const p = pipe<number>("kept")(
			{ first: (s) => s.input },
			{
				parallel: {
					a: (s) => {
						calls.push("a");
						if (fail) throw new Boom("a");
						return s.first + 1;
					},
					b: (s: { a: Outcome<number> }) => {
						calls.push("b");
						return s.a.ok ? s.a.value * 2 : -1;
					},
				},
				needs: { b: ["a"] },
				settle: true,
			},
		);
		let snapshot: SnapshotData | undefined;
		await p.run(1, {
			onSnapshot: (s) => {
				snapshot = JSON.parse(JSON.stringify(s)) as SnapshotData;
			},
		});
		expect(calls).toEqual(["a"]);
		expect(snapshot?.state.b).toEqual({
			ok: false,
			error: {
				name: "EsteiraError",
				message: 'esteira: "b" did not run because "a" did not complete',
			},
		});
		expect(snapshot?.trail.map((e) => `${e.path} ${e.status}`)).toContain(
			"b skipped",
		);

		fail = false;
		calls.length = 0;
		const restored = (await p.resume(snapshot as never)) as Record<
			string,
			{ ok: boolean }
		>;
		expect(calls).toEqual([]);
		expect(restored.b?.ok).toBe(false);

		// rerun of the dependent alone: what it needs is still a restored failure, so it is skipped again
		const alone = (await p.resume(snapshot as never, {
			rerun: ["b"],
		})) as Record<string, { ok: boolean; error?: unknown }>;
		expect(calls).toEqual([]);
		const error = alone.b?.error;
		if (!(error instanceof EsteiraError) || error.code !== "dependency")
			throw new Error("expected a dependency error");
		expect(error.details).toEqual({ path: "b", needs: ["a"] });

		const again = await p.resume(snapshot as never, { rerun: ["a", "b"] });
		expect(calls).toEqual(["a", "b"]);
		expect(again).toEqual({
			a: { ok: true, value: 2 },
			b: { ok: true, value: 4 },
		});
	});

	test("with settle, a branch waits for every ancestor: a restored parent does not free it while an ancestor runs again", async () => {
		let failBuild = false;
		let failDeploy = true;
		const calls: string[] = [];
		const p = pipe<number>("ancestors")(
			{ first: (s) => s.input },
			{
				parallel: {
					build: () => {
						calls.push("build");
						if (failBuild) throw new Boom("build");
						return 1;
					},
					test: (s: { build: Outcome<number> }) => {
						calls.push("test");
						return s.build.ok;
					},
					deploy: (s: { build: Outcome<number>; test: Outcome<boolean> }) => {
						calls.push("deploy");
						if (failDeploy) throw new Boom("deploy");
						return s.build.ok && s.test.ok;
					},
				},
				needs: { test: ["build"], deploy: ["test"] },
				settle: true,
			},
		);
		let snapshot: SnapshotData | undefined;
		await p.run(0, {
			onSnapshot: (s) => {
				snapshot = JSON.parse(JSON.stringify(s)) as SnapshotData;
			},
		});
		expect(calls).toEqual(["build", "test", "deploy"]);
		failBuild = true;
		failDeploy = false;
		calls.length = 0;
		const out = (await p.resume(snapshot as never, {
			rerun: ["build", "deploy"],
		})) as Record<string, { ok: boolean; value?: unknown; error?: unknown }>;
		// test stays restored (ok); deploy needs build through it, and build failed this time
		expect(calls).toEqual(["build"]);
		expect(out.test).toEqual({ ok: true, value: true });
		const error = out.deploy?.error;
		if (!(error instanceof EsteiraError) || error.code !== "dependency")
			throw new Error("expected a dependency error");
		expect(error.details).toEqual({ path: "deploy", needs: ["build"] });
	});

	test("a suspension held below a restored parent does not leave the group waiting", async () => {
		let snapshot: SnapshotData | undefined;
		let fail = true;
		const p = pipe<number>("held")(
			{ first: (s) => s.input },
			{
				parallel: {
					gate: { wait: {} },
					mid: (s) => s.first,
					last: (s: { gate: unknown; mid: number }) => {
						if (fail) throw new Boom("last");
						return `${String(s.gate)}:${s.mid}`;
					},
				},
				needs: { mid: ["gate"], last: ["mid"] },
			},
		);
		const first = suspendedSnapshot(await rejection(p.run(1)));
		const done = await rejection(
			p.resume(first as never, {
				signals: { gate: "g" },
				onSnapshot: (s) => {
					snapshot = JSON.parse(JSON.stringify(s)) as SnapshotData;
				},
			}),
		);
		expect(done).toBeInstanceOf(Boom);
		fail = false;
		// gate and mid are done; rerun of gate suspends it again: last is held, and the run suspends
		const again = await rejection(
			p.resume(snapshot as never, { rerun: ["gate"] }),
		);
		expect(again).toBeInstanceOf(EsteiraError);
		expect((again as EsteiraError).code).toBe("suspended");
	});

	test("a suspended branch holds what needs it (no node:end); resume with its signal runs them", async () => {
		const rec = recorder();
		const ran: string[] = [];
		const p = pipe<number>("approve")({
			parallel: {
				approve: { wait: {} },
				ship: (s: { approve: unknown }) => {
					ran.push("ship");
					return `shipped ${String(s.approve)}`;
				},
				notify: (s: { ship: string }) => {
					ran.push("notify");
					return `told ${s.ship}`;
				},
				audit: async (s) => {
					await tick();
					ran.push("audit");
					return s.input;
				},
			},
			needs: { ship: ["approve"], notify: ["ship"] },
		});
		const error = await rejection(p.run(5, { observers: [rec.observer] }));
		const snapshot = suspendedSnapshot(error);
		expect(ran).toEqual(["audit"]);
		const lines = rec.lines();
		expect(lines).toContain("end approve suspended");
		expect(lines).toContain("end audit ok");
		expect(
			lines.filter((l) => /^(start|end) (ship|notify)( |$)/.test(l)),
		).toEqual([]);

		const resumed = recorder();
		const out = await p.resume(snapshot as never, {
			signals: { approve: "yes" },
			observers: [resumed.observer],
		});
		expect(out).toEqual({
			approve: "yes",
			ship: "shipped yes",
			notify: "told shipped yes",
			audit: 5,
		});
		expect(ran).toEqual(["audit", "ship", "notify"]);
		expect(resumed.lines()).toContain("end audit restored");
	});

	test("resume after a failure runs what did not complete; rerun of an ancestor runs it again and keeps its completed dependents restored", async () => {
		// Decision: rerun runs the paths it names and what lies below them (nested steps), as everywhere else. A
		// dependent that completed stays restored, even when what it needs runs again: name it in rerun too to
		// run it again. A dependent that did not complete runs, and reads the new output of the ancestor.
		let fail = true;
		let builds = 0;
		const calls: string[] = [];
		const p = pipe<number>("rerun")(
			{ first: (s) => s.input },
			{
				parallel: {
					build: () => {
						calls.push("build");
						builds++;
						return `build${builds}`;
					},
					test: (s: { build: string }) => {
						calls.push("test");
						return `tested ${s.build}`;
					},
					deploy: (s: { build: string; test: string }) => {
						calls.push("deploy");
						if (fail) throw new Boom("deploy");
						return `${s.test} / deployed ${s.build}`;
					},
				},
				needs: { test: ["build"], deploy: ["test"] },
			},
		);
		let snapshot: SnapshotData | undefined;
		const error = await rejection(
			p.run(0, {
				onSnapshot: (s) => {
					snapshot = JSON.parse(JSON.stringify(s)) as SnapshotData;
				},
			}),
		);
		expect(error).toBeInstanceOf(Boom);
		expect(calls).toEqual(["build", "test", "deploy"]);
		expect(Object.keys(snapshot?.state ?? {}).sort()).toEqual([
			"build",
			"first",
			"test",
		]);

		fail = false;
		calls.length = 0;
		expect(await p.resume(snapshot as never)).toEqual({
			build: "build1",
			test: "tested build1",
			deploy: "tested build1 / deployed build1",
		});
		expect(calls).toEqual(["deploy"]);

		calls.length = 0;
		expect(await p.resume(snapshot as never, { rerun: ["build"] })).toEqual({
			build: "build2",
			test: "tested build1",
			deploy: "tested build1 / deployed build2",
		});
		expect(calls).toEqual(["build", "deploy"]);

		calls.length = 0;
		await p.resume(snapshot as never, { rerun: ["build", "test"] });
		expect(calls).toEqual(["build", "test", "deploy"]);
	});

	test("restored branches count as done: their outputs feed what needs them", async () => {
		const p = pipe<number>("feed")(
			{ first: (s) => s.input },
			{
				parallel: {
					a: (s) => s.first + 1,
					gate: { wait: {} },
					b: (s: { a: number; gate: unknown }) => `${s.a}:${String(s.gate)}`,
				},
				needs: { b: ["a", "gate"] },
			},
		);
		const snapshot = suspendedSnapshot(await rejection(p.run(1)));
		expect(snapshot.state.a).toBe(2);
		expect(
			await p.resume(snapshot as never, { signals: { gate: "g" } }),
		).toEqual({ a: 2, gate: "g", b: "2:g" });
	});
});

describe("parallel with needs (sync)", () => {
	test("branches run in a stable topological order", () => {
		const order: string[] = [];
		const p = pipe.sync<number>("topo")({
			parallel: {
				c: (s: { b: number }) => {
					order.push("c");
					return s.b + 1;
				},
				x: () => {
					order.push("x");
					return 0;
				},
				b: (s: { a: number }) => {
					order.push("b");
					return s.a + 1;
				},
				a: (s) => {
					order.push("a");
					return s.input;
				},
			},
			needs: { c: ["b"], b: ["a"] },
		});
		expect(p.run(1)).toEqual({ c: 3, x: 0, b: 2, a: 1 });
		expect(order).toEqual(["x", "a", "b", "c"]);
	});

	test("settle skips what needs a failed branch; without settle the failure skips what did not run", () => {
		const settled = pipe.sync<number>("sync-settle")({
			parallel: {
				a: (): number => {
					throw new Boom("a");
				},
				b: (s: { a: Outcome<number> }) => s.a.ok,
				c: (s) => s.input,
			},
			needs: { b: ["a"] },
			settle: true,
		});
		const out = settled.run(3) as Record<
			string,
			{ ok: boolean; value?: unknown; error?: unknown }
		>;
		expect(out.c).toEqual({ ok: true, value: 3 });
		const error = out.b?.error;
		if (!(error instanceof EsteiraError) || error.code !== "dependency")
			throw new Error("expected a dependency error");
		expect(error.details).toEqual({ path: "b", needs: ["a"] });

		const rec = recorder();
		const failing = pipe.sync<number>("sync-fail")({
			parallel: {
				b: (s: { a: number }) => s.a,
				a: (): number => {
					throw new Boom("a");
				},
				c: (s) => s.input,
			},
			needs: { b: ["a"] },
		});
		expect(() => failing.run(0, { observers: [rec.observer] })).toThrow(Boom);
		expect(rec.lines()).toEqual([
			"start (b+a+c)",
			"start a",
			"end a error",
			"end b skipped",
			"end c skipped",
			"end (b+a+c) error",
		]);
	});
});

describe("parallel with needs: canonical lists and failure over suspension", () => {
	test("the order inside a list of needs changes neither the version nor describe()", () => {
		const make = (list: readonly ("a" | "b")[]) =>
			pipe<number>("order")({
				parallel: {
					a: (s) => s.input,
					b: (s) => s.input + 1,
					c: (s: { a: number; b: number }) => s.a + s.b,
				},
				needs: { c: list },
			});
		const ab = make(["a", "b"]);
		const ba = make(["b", "a"]);
		const v = (p: object) => versionOf(compiledOf(p as never));
		expect(v(ba)).toBe(v(ab));
		expect(v(ba)).toMatch(/^1:/);
		expect(ba.describe()).toEqual(ab.describe());
		expect(ba.describe().children[0]?.policy?.needs).toEqual({ c: ["a", "b"] });
	});

	const build = (sync: boolean, concurrency?: number) => {
		const ran: string[] = [];
		const branches = {
			w: { wait: {} },
			x: (): number => {
				ran.push("x");
				throw new Boom("x");
			},
			d: (s: { w: Outcome<unknown> }) => {
				ran.push("d");
				return `d:${s.w.ok ? String(s.w.value) : "?"}`;
			},
			y: () => {
				ran.push("y");
				return "y";
			},
			z: () => {
				ran.push("z");
				return "z";
			},
		};
		const stage = {
			parallel: branches,
			needs: { d: ["w"], y: ["x"], z: ["d", "x"] },
			settle: true,
			...(concurrency !== undefined ? { concurrency } : {}),
		} as const;
		const p = sync
			? pipe.sync<number>("held-and-failed")(stage as never)
			: pipe<number>("held-and-failed")(stage as never);
		return { p, ran };
	};

	const runOf = async (sync: boolean, concurrency?: number) => {
		const { p, ran } = build(sync, concurrency);
		const rec = recorder();
		let error: unknown;
		try {
			await p.run(1, { observers: [rec.observer] });
		} catch (caught) {
			error = caught;
		}
		return { p, ran, lines: rec.lines(), snapshot: suspendedSnapshot(error) };
	};

	test("a branch below a suspended one and a failed one is skipped at once, in sync and async alike", async () => {
		const sync = await runOf(true);
		const one = await runOf(false, 1);
		const free = await runOf(false);
		for (const run of [sync, one, free]) {
			expect(run.ran).toEqual(["x"]);
			expect(run.lines).toContain("end z skipped");
			expect(run.lines).toContain("end y skipped");
			expect(run.lines.filter((l) => / d( |$)/.test(l))).toEqual([]);
		}
		// ids, tokens and times change per run, and the version hashes the mode; the rest must match
		const volatile = new Set(["runId", "token", "version", "duration", "at"]);
		const strip = (s: SnapshotData): unknown =>
			JSON.parse(
				JSON.stringify(s, (key, value) => (volatile.has(key) ? "-" : value)),
			);
		expect(one.lines).toEqual(sync.lines);
		expect(free.lines).toEqual(sync.lines);
		expect(strip(one.snapshot)).toEqual(strip(sync.snapshot));
		expect(strip(free.snapshot)).toEqual(strip(sync.snapshot));
		expect(sync.snapshot.state.z).toEqual({
			ok: false,
			error: {
				name: "EsteiraError",
				message: expect.stringContaining('"x"'),
			},
		});

		for (const run of [one, free]) {
			const out = (await run.p.resume(run.snapshot as never, {
				signals: { w: "go" },
			})) as Record<string, { ok: boolean; value?: unknown }>;
			expect(run.ran).toEqual(["x", "d"]);
			expect(out.d).toEqual({ ok: true, value: "d:go" });
			expect(out.z?.ok).toBe(false);
			expect(out.y?.ok).toBe(false);
		}
		const out = (await sync.p.resume(sync.snapshot as never, {
			signals: { w: "go" },
		})) as Record<string, { ok: boolean; value?: unknown }>;
		expect(sync.ran).toEqual(["x", "d"]);
		expect(out.d).toEqual({ ok: true, value: "d:go" });
		expect(out.z?.ok).toBe(false);
	});
});
