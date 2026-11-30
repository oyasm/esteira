import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import type { SnapshotData } from "../domain/snapshot";
import { versionOf } from "../domain/version";
import { manualClock } from "../exec/clock";
import { manualScheduler, memoryEvents, memoryStore } from "../testing";
import { createEngine } from "./engine";

/**
 * A deploy that changes the structure of a pipe while runs of the old one are suspended or failed: two engines
 * over one store, the first with v1 and the second with v2.
 */
function deploy() {
	const store = memoryStore();
	const events = memoryEvents();
	const effects: string[] = [];
	const validated: unknown[] = [];
	const hold = {
		run: (s: { input: string }) => {
			effects.push(`hold ${s.input}`);
			return s.input;
		},
		undo: (held: string) => {
			effects.push(`release ${held}`);
		},
	};
	let fail = true;
	const v1 = pipe<string, string>("flow")(
		{ hold },
		{ approval: { wait: { validate: (raw) => String(raw) } } },
		{
			finish: (s) => {
				if (fail) throw new TypeError("down");
				return `${s.hold}:${s.approval}`;
			},
		},
	);
	const v2 = pipe<string, string>("flow")(
		{ hold },
		{ check: (s) => s.hold.length },
		{
			approval: {
				wait: {
					validate: (raw) => {
						validated.push(raw);
						return String(raw);
					},
				},
			},
		},
		{ finish: (s) => `${s.hold}:${s.check}:${s.approval}` },
	);
	const old = createEngine({ pipes: { flow: v1 }, store, events });
	const next = createEngine({ pipes: { flow: v2 }, store, events });
	return {
		store,
		events,
		effects,
		validated,
		old,
		next,
		v1,
		v2,
		succeed: () => {
			fail = false;
		},
	};
}

/** The code and reason of an EsteiraError a promise rejects with. */
const reasonOf = (p: Promise<unknown>) =>
	p.then(
		() => "resolved",
		(e) =>
			e instanceof EsteiraError
				? `${e.code}:${"reason" in e.details ? e.details.reason : ""}`
				: String(e),
	);

describe("a run of another version is refused before it is claimed", () => {
	test("signal rejects snapshot-mismatch, writes nothing and runs no validate of the new pipe", async () => {
		const { store, events, old, next, validated, succeed } = deploy();
		const run = await old.start("flow", "x", { runId: "r" });
		expect(run.status).toBe("suspended");
		const token = run.waits[0]?.token ?? "";
		const before = await events.read("r");

		const error = await next.signal({ token }, "yes").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error).toMatchObject({
			code: "snapshot-mismatch",
			details: { reason: "version", actual: run.version },
		});
		expect(failureOf(error)).toMatchObject({ pipe: "flow", phase: "snapshot" });
		expect(
			await reasonOf(next.signal({ runId: "r", path: "approval" }, "yes")),
		).toBe("snapshot-mismatch:version");
		expect(await store.get("r")).toEqual(run);
		expect(await events.read("r")).toEqual(before);
		expect(validated).toEqual([]);

		// The run is still suspended, and the engine of its version resumes it.
		succeed();
		const done = await old.signal({ token }, "yes");
		expect(done).toMatchObject({ status: "ok", output: "x:yes" });
	});

	test("retry rejects for a failed run and for a running one, writing nothing", async () => {
		const { store, events, old, next } = deploy();
		const started = await old.start("flow", "x", { runId: "r" });
		const failed = await old.signal(
			{ token: started.waits[0]?.token ?? "" },
			"y",
		);
		expect(failed).toMatchObject({
			status: "error",
			error: { message: "down" },
		});
		const before = await events.read("r");
		expect(await reasonOf(next.retry("r"))).toBe("snapshot-mismatch:version");
		expect(await store.get("r")).toEqual(failed);

		// A "running" run whose worker died.
		const running = {
			...failed,
			status: "running" as const,
			revision: failed.revision + 1,
		};
		delete running.error;
		expect(await store.update(running, failed.revision)).toBe(true);
		expect(await reasonOf(next.retry("r"))).toBe("snapshot-mismatch:version");
		expect(await store.get("r")).toEqual(running);
		expect(await events.read("r")).toEqual(before);
	});

	test("cancel rejects and compensates nothing", async () => {
		const { store, events, old, next, effects } = deploy();
		const run = await old.start("flow", "x", { runId: "r" });
		const before = await events.read("r");
		expect(await reasonOf(next.cancel("r"))).toBe("snapshot-mismatch:version");
		expect(await store.get("r")).toEqual(run);
		expect(await events.read("r")).toEqual(before);
		expect(effects).toEqual(["hold x"]);
		expect(await old.cancel("r")).toMatchObject({ status: "cancelled" });
		expect(effects).toEqual(["hold x", "release x"]);
	});

	test("handle replies an error with the details of the mismatch", async () => {
		const { store, old, next } = deploy();
		const run = await old.start("flow", "x", { runId: "r" });
		const reply = await next.handle({
			type: "signal",
			token: run.waits[0]?.token ?? "",
			payload: "yes",
		});
		expect(reply).toMatchObject({
			type: "error",
			error: {
				name: "EsteiraError",
				code: "snapshot-mismatch",
				details: { reason: "version", actual: run.version },
			},
		});
		expect(await store.get("r")).toEqual(run);
	});
});

/** Versions of pipe "flow": v1, v2 (a new step) and v2 with migrations (manual version "2"). */
function versions() {
	const store = memoryStore();
	const events = memoryEvents();
	const ran: string[] = [];
	const approval = { wait: { validate: (raw: unknown) => String(raw) } };
	const hold = {
		run: (s: { input: string }) => s.input,
		undo: (held: string) => {
			ran.push(`release ${held}`);
		},
	};
	const v1 = pipe<string, string>("flow")(
		{ hold },
		{ approval },
		{
			finish: (s) => {
				ran.push("v1");
				return `v1 ${s.hold}:${s.approval}`;
			},
		},
	);
	const from = versionOf(compiledOf(v1));
	const newStep = { check: (s: { hold: string }) => s.hold.length };
	const v2 = pipe<string, string>("flow")(
		{ hold },
		newStep,
		{ approval },
		{
			finish: (s) => {
				ran.push("v2");
				return `v2 ${s.hold}:${s.check}:${s.approval}`;
			},
		},
	);
	// The new step has nothing to restore in an old snapshot: it runs on resume, as any step not done.
	const migrated = pipe<string, string>("flow", {
		version: "2",
		migrate: { [from]: (s) => ({ ...s, version: "2" }) },
	})(
		{ hold },
		newStep,
		{ approval },
		{
			finish: (s) => {
				ran.push("v2m");
				return `v2m ${s.hold}:${s.check}:${s.approval}`;
			},
		},
	);
	return { store, events, ran, v1, v2, migrated, from };
}

/** The wait "approval" renamed "review", in a snapshot of v1. */
function renameWait(s: SnapshotData): SnapshotData {
	const { approval, ...rest } = s.suspended ?? {};
	return {
		...s,
		version: "2",
		at: s.at === "approval" ? "review" : s.at,
		suspended: approval ? { ...rest, review: approval } : rest,
		trail: s.trail.map((t) =>
			t.path === "approval" ? { ...t, path: "review" } : t,
		),
	};
}

describe("several versions of a pipe in one engine", () => {
	test("[v2, v1]: a run suspended in v1 ends in v1, a new run starts in v2", async () => {
		const { store, events, ran, v1, v2 } = versions();
		const old = createEngine({ pipes: { flow: v1 }, store, events });
		const both = createEngine({ pipes: { flow: [v2, v1] }, store, events });
		const run = await old.start("flow", "x", { runId: "old" });
		const fresh = await both.start("flow", "y", { runId: "new" });
		expect(fresh.version).toBe(versionOf(compiledOf(v2)));
		expect(fresh.version).not.toBe(run.version);

		const done = await both.signal({ token: run.waits[0]?.token ?? "" }, "ok");
		expect(done).toMatchObject({
			status: "ok",
			output: "v1 x:ok",
			version: run.version,
		});
		const next = await both.signal({ runId: "new", path: "approval" }, "ok");
		expect(next).toMatchObject({
			status: "ok",
			output: "v2 y:1:ok",
			version: fresh.version,
		});
		expect(ran).toEqual(["v1", "v2"]);
		// describe and spec are of the current version.
		expect(await both.handle({ type: "describe", pipe: "flow" })).toEqual({
			type: "description",
			description: v2.describe(),
		});
		expect(await both.handle({ type: "spec", pipe: "flow" })).toEqual({
			type: "spec",
			spec: v2.toJSON(),
		});
	});

	test("[v2, v1]: retry and cancel of a v1 run go on in v1", async () => {
		const { store, ran, v1, v2 } = versions();
		const old = createEngine({ pipes: { flow: v1 }, store });
		const both = createEngine({ pipes: { flow: [v2, v1] }, store });
		const run = await old.start("flow", "x", { runId: "r" });
		expect(await both.cancel("r")).toMatchObject({
			status: "cancelled",
			version: run.version,
		});
		expect(ran).toEqual(["release x"]);

		const other = await old.start("flow", "z", { runId: "s" });
		const running = {
			...other,
			status: "running" as const,
			revision: other.revision + 1,
		};
		await store.update(running, other.revision);
		// A "running" run is retried from its snapshot, which still waits: it suspends again, in v1.
		expect(await both.retry("s")).toMatchObject({
			status: "suspended",
			version: run.version,
		});
	});

	test("a current version with migrate resumes a v1 run migrated and records version 2", async () => {
		const { store, events, ran, v1, migrated } = versions();
		const old = createEngine({ pipes: { flow: v1 }, store, events });
		const next = createEngine({ pipes: { flow: migrated }, store, events });
		const run = await old.start("flow", "x", { runId: "r" });
		const done = await next.signal({ token: run.waits[0]?.token ?? "" }, "ok");
		expect(done).toMatchObject({
			status: "ok",
			output: "v2m x:1:ok",
			version: "2",
		});
		expect(done.snapshot?.version).toBe("2");
		expect(ran).toEqual(["v2m"]);
	});

	test("a migration that renames the wait: signal by the new path, by token and by the old path", async () => {
		const { store, ran, v1, from } = versions();
		const renamed = pipe<string, string>("flow", {
			version: "2",
			migrate: { [from]: renameWait },
		})(
			{ hold: (s) => s.input },
			{ review: { wait: { validate: (raw: unknown) => String(raw) } } },
			{
				finish: (s) => {
					ran.push("renamed");
					return `${s.hold}:${s.review}`;
				},
			},
		);
		const old = createEngine({ pipes: { flow: v1 }, store });
		const next = createEngine({ pipes: { flow: renamed }, store });
		const a = await old.start("flow", "a", { runId: "a" });
		const b = await old.start("flow", "b", { runId: "b" });
		const c = await old.start("flow", "c", { runId: "c" });

		// The new path is in the migrated snapshot only, not in the waits of the stored record.
		expect(
			await next.signal({ runId: "a", path: "review" }, "ok"),
		).toMatchObject({ status: "ok", output: "a:ok", version: "2" });
		expect(
			await next.signal({ token: b.waits[0]?.token ?? "" }, "ok"),
		).toMatchObject({ status: "ok", output: "b:ok", version: "2" });
		// The old path is in the stored record only: its token still waits in the migrated snapshot.
		expect(
			await next.signal({ runId: "c", path: "approval" }, "ok"),
		).toMatchObject({ status: "ok", output: "c:ok", version: "2" });
		expect(ran).toEqual(["renamed", "renamed", "renamed"]);
		expect(a.waits[0]?.path).toBe("approval");
		expect(c.status).toBe("suspended");
	});

	test("a signal at a path or token the migrated snapshot does not wait on is refused, writing nothing", async () => {
		const { store, v1, from } = versions();
		// The migration gives the wait a new token: the old path and the old token reach nothing.
		const retoken = (s: SnapshotData): SnapshotData => {
			const renamed = renameWait(s);
			const review = renamed.suspended?.review;
			return review
				? { ...renamed, suspended: { review: { ...review, token: "new" } } }
				: renamed;
		};
		const renamed = pipe<string, string>("flow", {
			version: "2",
			migrate: { [from]: retoken },
		})(
			{ hold: (s) => s.input },
			{ review: { wait: { validate: (raw: unknown) => String(raw) } } },
			{ finish: (s) => `${s.hold}:${s.review}` },
		);
		const old = createEngine({ pipes: { flow: v1 }, store });
		const next = createEngine({ pipes: { flow: renamed }, store });
		const run = await old.start("flow", "x", { runId: "r" });
		expect(
			await reasonOf(next.signal({ runId: "r", path: "approval" }, "ok")),
		).toBe("snapshot-mismatch:signal");
		expect(
			await reasonOf(next.signal({ token: run.waits[0]?.token ?? "" }, "ok")),
		).toBe("snapshot-mismatch:signal");
		expect(
			await reasonOf(next.signal({ runId: "r", path: "other" }, "ok")),
		).toBe("snapshot-mismatch:signal");
		expect(await store.get("r")).toEqual(run);
		expect(
			await next.signal({ runId: "r", path: "review" }, "ok"),
		).toMatchObject({ status: "ok", output: "x:ok", version: "2" });
	});

	test("the exact version wins over a migration of the current one", async () => {
		const { store, v1, migrated } = versions();
		const old = createEngine({ pipes: { flow: v1 }, store });
		const both = createEngine({ pipes: { flow: [migrated, v1] }, store });
		const run = await old.start("flow", "x");
		expect(
			await both.signal({ token: run.waits[0]?.token ?? "" }, "ok"),
		).toMatchObject({ output: "v1 x:ok", version: run.version });
		expect((await both.start("flow", "y")).version).toBe("2");
	});

	test("a list of versions must be non-empty, of one pipe, without a version twice", () => {
		const { v1, v2 } = versions();
		const other = pipe<string, string>("other")({ a: (s) => s.input });
		const store = memoryStore();
		const make = (pipes: Record<string, unknown>) => () =>
			createEngine({ pipes: pipes as never, store });
		expect(make({ flow: [] })).toThrow(TypeError);
		expect(make({ flow: [v2, other] })).toThrow(TypeError);
		expect(make({ flow: [v1, v1] })).toThrow(TypeError);
		expect(make({ flow: [v2, {}] })).toThrow(TypeError);
		expect(make({ flow: [v2, v1], other })).not.toThrow();
	});

	test("deploy end to end: drain on [v2, v1], migrate with v2 alone, refuse without migrate", async () => {
		const { store, events, v1, v2, migrated } = versions();
		const before = createEngine({ pipes: { flow: v1 }, store, events });
		const tokenOf = async (runId: string) =>
			(await before.start("flow", runId, { runId })).waits[0]?.token ?? "";
		// 1. Runs start and suspend in v1.
		const drained = await tokenOf("a");
		const carried = await tokenOf("b");
		const stuck = await tokenOf("c");

		// 2. Deployed with both versions: the old run ends in v1.
		const draining = createEngine({ pipes: { flow: [v2, v1] }, store, events });
		expect(await draining.signal({ token: drained }, "ok")).toMatchObject({
			status: "ok",
			output: "v1 a:ok",
		});

		// 3. Only v2, with migrate: the old run is carried forward.
		const migrating = createEngine({
			pipes: { flow: migrated },
			store,
			events,
		});
		expect(await migrating.signal({ token: carried }, "ok")).toMatchObject({
			status: "ok",
			output: "v2m b:1:ok",
			version: "2",
		});

		// 4. Only v2, without migrate: refused, the record is left as it was.
		const strict = createEngine({ pipes: { flow: v2 }, store, events });
		const record = await store.get("c");
		const history = await events.read("c");
		expect(await reasonOf(strict.signal({ token: stuck }, "ok"))).toBe(
			"snapshot-mismatch:version",
		);
		expect(await store.get("c")).toEqual(record);
		expect(await events.read("c")).toEqual(history);
		expect(record?.status).toBe("suspended");
	});
});

describe("a migration that throws, through engine.handle", () => {
	test("signal, retry and cancel reply its error with details { phase: snapshot } and write nothing", async () => {
		const { store, v1, from } = versions();
		const broken = pipe<string, string>("flow", {
			version: "2",
			migrate: {
				[from]: () => {
					throw new TypeError("cannot migrate");
				},
			},
		})({ hold: (s) => s.input }, { finish: (s) => s.hold });
		const old = createEngine({ pipes: { flow: v1 }, store });
		const next = createEngine({ pipes: { flow: broken }, store });
		const run = await old.start("flow", "x", { runId: "r" });
		const expected = {
			type: "error" as const,
			error: {
				name: "TypeError",
				message: "cannot migrate",
				details: { phase: "snapshot" },
			},
		};
		expect(
			await next.handle({
				type: "signal",
				token: run.waits[0]?.token ?? "",
				payload: "ok",
			}),
		).toEqual(expected);
		expect(await next.handle({ type: "cancel", runId: "r" })).toEqual(expected);
		const failed = { ...run, status: "error" as const, revision: 1 };
		await store.update(failed, run.revision);
		expect(await next.handle({ type: "retry", runId: "r" })).toEqual(expected);
		expect(await store.get("r")).toEqual(failed);
	});
});

describe("fire leaves a run no version can resume as it is", () => {
	test("deadline and retry jobs resolve the run untouched, and fireDue goes on to the next job", async () => {
		const store = memoryStore();
		const scheduler = manualScheduler();
		const clock = manualClock(0);
		const steps = {
			first: (s: { input: string }) => s.input,
			second: (s: { input: string }) => {
				if (s.input === "fail") throw new TypeError("down");
				return s.input;
			},
		};
		const approval = { wait: { deadline: 100 } };
		const v1 = pipe<string, unknown>("timed", { version: "1" })(
			{ first: steps.first },
			{ second: steps.second },
			{ approval },
		);
		const v2 = pipe<string, unknown>("timed", { version: "2" })(
			{ first: steps.first },
			{ second: steps.second },
			{ approval },
		);
		const ports = { store, scheduler, clock };
		const old = createEngine({ pipes: { timed: v1 }, ...ports });
		const next = createEngine({ pipes: { timed: v2 }, ...ports });
		const waiting = await old.start("timed", "a", { runId: "a" });
		const failed = await old.start("timed", "fail", { runId: "b" });
		expect(failed).toMatchObject({ status: "error", version: "1" });
		await scheduler.schedule({ at: 0, runId: "b", reason: "retry" });
		await next.start("timed", "c", { runId: "c" });
		await clock.advance(100);
		const [deadline, retry] = scheduler.due(clock.now());

		expect(
			await next.fire(deadline ?? { at: 0, runId: "", reason: "deadline" }),
		).toEqual(waiting);
		expect(
			await next.fire(retry ?? { at: 0, runId: "", reason: "retry" }),
		).toEqual(failed);
		await scheduler.fireDue(next, clock.now());
		expect(await store.get("a")).toEqual(waiting);
		expect(await store.get("b")).toEqual(failed);
		expect(await store.get("c")).toMatchObject({ status: "cancelled" });
	});
});

describe("a migrated claim writes the migrated snapshot with the new version", () => {
	/** deploy(): a v1 run failed at finish, after its wait was answered; and v2 with a migration from v1. */
	async function failedInV1(check: (s: { hold: string }) => number) {
		const { store, old, v1, effects } = deploy();
		const started = await old.start("flow", "x", { runId: "r" });
		const failed = await old.signal(
			{ token: started.waits[0]?.token ?? "" },
			"y",
		);
		const from = versionOf(compiledOf(v1));
		const migrations: string[] = [];
		const v2 = pipe<string, string>("flow", {
			version: "2",
			migrate: {
				[from]: (s) => {
					migrations.push(s.version);
					return { ...s, version: "2" };
				},
			},
		})(
			{
				hold: {
					run: (s: { input: string }) => s.input,
					undo: (held: string) => {
						effects.push(`release ${held}`);
					},
				},
			},
			{ check },
			{ approval: { wait: {} } },
			{ finish: (s) => `${s.hold}:${s.check}` },
		);
		const next = createEngine({ pipes: { flow: v2 }, store });
		return { store, next, failed, migrations, effects };
	}

	test("retry that fails before its first checkpoint keeps snapshot.version === version", async () => {
		const { next, failed, migrations } = await failedInV1(() => {
			throw new TypeError("check down");
		});
		expect(failed.status).toBe("error");
		const retried = await next.retry("r");
		expect(retried).toMatchObject({
			status: "error",
			version: "2",
			error: { message: "check down" },
		});
		expect(retried.snapshot?.version).toBe(retried.version);
		// Migrated before the claim only: the resume gets the migrated snapshot.
		expect(migrations).toHaveLength(1);
	});

	test("cancel compensates the migrated snapshot, migrating it once", async () => {
		const { next, migrations, effects } = await failedInV1(
			(s) => s.hold.length,
		);
		const cancelled = await next.cancel("r");
		expect(cancelled).toMatchObject({ status: "cancelled", version: "2" });
		expect(cancelled.snapshot?.version).toBe("2");
		expect(effects).toEqual(["hold x", "release x"]);
		expect(migrations).toHaveLength(1);
	});
});
