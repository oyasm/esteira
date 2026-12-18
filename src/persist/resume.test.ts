import { describe, expect, test } from "bun:test";
import { pipe, prepare } from "../compose";
import { codec } from "../declare/nodes";
import { compiledOf } from "../declare/pipe";
import {
	EsteiraError,
	type EsteiraErrorDetails,
	failureOf,
} from "../domain/errors";
import { manualClock } from "../exec/clock";
import type { Sink } from "../exec/hooks";
import type { PipeEvent, Snapshot, SnapshotData } from "../types";
import { createResume } from "./resume";
import { admitAhead, takeAdmitted } from "./signals";

type SnapshotMismatchReason =
	EsteiraErrorDetails["snapshot-mismatch"]["reason"];

/** The details of an EsteiraError "snapshot-mismatch"; fails the test for any other error. */
function mismatchOf(error: unknown): EsteiraErrorDetails["snapshot-mismatch"] {
	if (error instanceof EsteiraError && error.code === "snapshot-mismatch")
		return error.details;
	throw error;
}

const resume = createResume(prepare);

async function rejection(promise: unknown): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("did not reject");
}

function recorder() {
	const events: (PipeEvent & { output?: unknown })[] = [];
	const sink: Sink = {
		emit(event, values) {
			events.push({ ...event, ...values });
		},
	};
	const lines = () =>
		events.map((e) => {
			switch (e.type) {
				case "node:start":
					return `start ${e.path}`;
				case "node:end":
					return `end ${e.path} ${e.status}`;
				case "node:choice":
					return `choice ${e.path} ${e.choice}`;
				case "run:start":
					return `run:start${e.resumed ? " resumed" : ""}`;
				default:
					return e.type;
			}
		});
	return { sink, events, lines };
}

/** Resumes with a recording sink. */
function resumeWith(p: object, snapshot: unknown, options = {}) {
	const r = recorder();
	const result = resume(compiledOf(p as never), snapshot, options, {
		sink: r.sink,
	});
	return { result, ...r };
}

const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** A three-step pipe whose step c fails while fail.c is true; counts runs per step. */
function counted() {
	const runs = { a: 0, b: 0, c: 0 };
	const fail = { c: true };
	const p = pipe<number, number>("p")(
		{
			a: (s) => {
				runs.a++;
				return s.input + 1;
			},
		},
		{
			b: (s) => {
				runs.b++;
				return s.a * 2;
			},
		},
		{
			c: (s) => {
				runs.c++;
				if (fail.c) throw new Error("c failed");
				return s.b + 1;
			},
		},
	);
	return { p, runs, fail };
}

async function failedSnapshot<P>(run: Promise<unknown>): Promise<P> {
	const error = await rejection(run);
	const snapshot = failureOf(error)?.snapshot;
	if (!snapshot) throw new Error("no snapshot", { cause: error });
	return snapshot as P;
}

describe("validation", () => {
	const { p } = counted();
	const reasonOf = async (
		snapshot: unknown,
	): Promise<SnapshotMismatchReason> => {
		const error = await rejection(p.resume(snapshot as never));
		expect(error).toBeInstanceOf(EsteiraError);
		expect(failureOf(error)?.phase).toBe("snapshot");
		return mismatchOf(error).reason;
	};
	const good = async () => {
		const { p: q, fail } = counted();
		fail.c = true;
		return failedSnapshot<SnapshotData>(q.run(1, { onSnapshot: () => {} }));
	};

	test("resume rejects a non-object with EsteiraError snapshot-mismatch reason shape", async () => {
		expect(await reasonOf(null)).toBe("shape");
		expect(await reasonOf("x")).toBe("shape");
	});

	test("resume rejects a snapshot whose state is not a plain object (reason shape)", async () => {
		const s = await good();
		expect(await reasonOf({ ...s, state: [] })).toBe("shape");
		expect(await reasonOf({ ...s, state: new Map() })).toBe("shape");
		expect(await reasonOf({ ...s, trail: [1] })).toBe("shape");
		expect(await reasonOf({ ...s, at: 3 })).toBe("shape");
	});

	test("resume rejects a snapshot of another pipe (reason pipe)", async () => {
		const s = await good();
		const error = await rejection(p.resume({ ...s, pipe: "other" } as never));
		expect(mismatchOf(error)).toEqual({
			reason: "pipe",
			expected: "p",
			actual: "other",
		});
	});

	test("resume rejects a snapshot of a changed pipe (reason version)", async () => {
		const s = await good();
		const changed = pipe<number, number>("p")(
			{ a: (s) => s.input },
			{ b: (s) => s.a },
			{ c: (s) => s.b },
			{ d: (s) => s.c },
		);
		const error = await rejection(changed.resume(s as never));
		expect(mismatchOf(error).reason).toBe("version");
		expect((error as Error).message).toContain("structure changed");
	});

	test("resume rejects an unknown path in state (reason path)", async () => {
		const s = await good();
		expect(await reasonOf({ ...s, state: { ...s.state, zzz: 1 } })).toBe(
			"path",
		);
		expect(await reasonOf({ ...s, state: { "": 1 } })).toBe("path");
	});

	test("resume rejects an at that is not a root stage (reason path)", async () => {
		const s = await good();
		expect(await reasonOf({ ...s, at: "nope" })).toBe("path");
	});

	test("async resume rejects instead of throwing; sync resume throws", () => {
		const promise = p.resume(null as never);
		expect(promise).toBeInstanceOf(Promise);
		promise.catch(() => {});
		const q = pipe.sync<number, number>("q")({ a: (s) => s.input });
		expect(() => q.resume(null as never)).toThrow(EsteiraError);
	});

	test('EsteiraError "snapshot-mismatch" is an Error with a reason', () => {
		const e = new EsteiraError(
			"snapshot-mismatch",
			{ reason: "version", expected: "a", actual: "b" },
			"m",
		);
		expect(e).toBeInstanceOf(Error);
		expect(e.name).toBe("EsteiraError");
		expect(e.message).toBe("m");
		const reason: SnapshotMismatchReason = e.details.reason;
		expect(reason).toBe("version");
	});
});

describe("resume", () => {
	test("fail at a step, resume from failureOf(error).snapshot, completed steps do not run again", async () => {
		const { p, runs, fail } = counted();
		const snapshot = await failedSnapshot<Snapshot<typeof p>>(
			p.run(1, { onSnapshot: () => {} }),
		);
		expect(snapshot.at).toBe("c");
		expect(runs).toEqual({ a: 1, b: 1, c: 1 });
		fail.c = false;
		const { result, lines } = resumeWith(p, snapshot);
		expect(await result).toBe(5);
		expect(runs).toEqual({ a: 1, b: 1, c: 2 });
		expect(lines()).toEqual([
			"run:start resumed",
			"end a restored",
			"end b restored",
			"start c",
			"end c ok",
			"run:end",
		]);
	});

	test("resume after JSON.stringify/parse with codecs restores Date and Map", async () => {
		let seen: unknown[] = [];
		let fail = true;
		const p = pipe<number>("p")(
			{
				at: {
					run: () => new Date(5),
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
			{
				use: (s) => {
					seen = [s.at, s.m];
					if (fail) throw new Error("x");
					return s.m.get("k");
				},
			},
		);
		const snapshot = await failedSnapshot(p.run(1, { onSnapshot: () => {} }));
		fail = false;
		expect(await p.resume(roundTrip(snapshot) as never)).toBe(1);
		expect(seen[0]).toBeInstanceOf(Date);
		expect((seen[0] as Date).getTime()).toBe(5);
		expect(seen[1]).toBeInstanceOf(Map);
	});

	test("resume from the final snapshot (at: null) returns the output without running steps", async () => {
		const { p, runs, fail } = counted();
		fail.c = false;
		const snapshots: SnapshotData[] = [];
		expect(
			await p.run(1, {
				onSnapshot: (s) => {
					snapshots.push(s as SnapshotData);
				},
			}),
		).toBe(5);
		const last = snapshots.at(-1) as SnapshotData;
		expect(last.at).toBeNull();
		expect(await p.resume(roundTrip(last) as never)).toBe(5);
		expect(runs).toEqual({ a: 1, b: 1, c: 1 });
	});

	test("resume keeps the runId of the snapshot, unless options.runId is given", async () => {
		const ids: string[] = [];
		let fail = true;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: (_s, ctx) => {
					ids.push(ctx.runId);
					if (fail) throw new Error("x");
					return 1;
				},
			},
		);
		const snapshot = await failedSnapshot<Snapshot<typeof p>>(
			p.run(1, { runId: "r-1", onSnapshot: () => {} }),
		);
		fail = false;
		await p.resume(snapshot);
		await p.resume(snapshot, { runId: "r-2" });
		expect(ids).toEqual(["r-1", "r-1", "r-2"]);
	});

	test("decode that throws rejects with that error, phase snapshot", async () => {
		const boom = new Error("bad data");
		const p = pipe<number>("p")(
			{
				a: {
					run: (s) => s.input,
					encode: (v: number) => v,
					decode: (_: number): number => {
						throw boom;
					},
				},
			},
			{
				b: (): number => {
					throw new Error("x");
				},
			},
		);
		const snapshot = await failedSnapshot(p.run(1, { onSnapshot: () => {} }));
		const error = await rejection(p.resume(snapshot as never));
		expect(error).toBe(boom);
		expect(failureOf(error)).toMatchObject({ path: "a", phase: "snapshot" });
	});

	test("a step that returned undefined is not run again after a JSON round trip", async () => {
		let emails = 0;
		let fail = true;
		const p = pipe<number>("p")(
			{
				send: () => {
					emails++;
				},
			},
			{
				b: () => {
					if (fail) throw new Error("x");
					return 1;
				},
			},
		);
		const snapshot = await failedSnapshot(p.run(1, { onSnapshot: () => {} }));
		fail = false;
		expect(await p.resume(roundTrip(snapshot) as never)).toBe(1);
		expect(emails).toBe(1);
	});

	test("a skipped when is restored, not re-evaluated", async () => {
		let predicates = 0;
		let fail = true;
		const p = pipe<number>("p")(
			{
				review: {
					when: () => {
						predicates++;
						return false;
					},
					run: () => "reviewed",
				},
			},
			{ b: (s) => s.review ?? "none" },
			{
				c: (s) => {
					if (fail) throw new Error("x");
					return s.b;
				},
			},
		);
		const snapshot = await failedSnapshot(p.run(1, { onSnapshot: () => {} }));
		fail = false;
		const { result, lines } = resumeWith(p, roundTrip(snapshot));
		expect(await result).toBe("none");
		expect(predicates).toBe(1);
		expect(lines()).toContain("end review restored");
	});
});

describe("delicate cases", () => {
	test("parallel: completed branches are restored, the others run again", async () => {
		const runs = { a: 0, b: 0 };
		let fail = true;
		const p = pipe<number>("p")(
			{
				parallel: {
					a: (s) => {
						runs.a++;
						return s.input + 1;
					},
					b: async (s) => {
						runs.b++;
						await new Promise((r) => setTimeout(r, 1));
						if (fail) throw new Error("b");
						return s.input + 2;
					},
				},
			},
			{ sum: (s) => s.a + s.b },
		);
		const snapshot = await failedSnapshot<SnapshotData>(
			p.run(1, { onSnapshot: () => {} }),
		);
		expect(snapshot.at).toBe("a");
		expect(snapshot.state).toEqual({ a: 2 });
		fail = false;
		expect(await p.resume(roundTrip(snapshot) as never)).toBe(5);
		expect(runs).toEqual({ a: 1, b: 2 });
	});

	test("parallel: concurrency is respected for the branches that run again", async () => {
		let active = 0;
		let max = 0;
		let fail = true;
		const slow = (v: number) => async () => {
			active++;
			max = Math.max(max, active);
			await new Promise((r) => setTimeout(r, 2));
			active--;
			return v;
		};
		let xs = 0;
		const p = pipe<number>("p")({
			parallel: {
				x: () => {
					xs++;
					return 9;
				},
				a: async (): Promise<number> => {
					await new Promise((r) => setTimeout(r, 1));
					if (fail) throw new Error("a");
					return 0;
				},
				b: slow(1),
				c: slow(2),
				d: slow(3),
			},
			concurrency: 2,
		});
		const snapshot = await failedSnapshot<SnapshotData>(
			p.run(1, { onSnapshot: () => {} }),
		);
		expect(snapshot.state).toEqual({ x: 9 });
		// The branch aborted in the first run ignores the signal: it must end before the resume is measured.
		while (active > 0) await new Promise((r) => setTimeout(r, 1));
		fail = false;
		max = 0;
		expect(await p.resume(snapshot as never)).toEqual({
			x: 9,
			a: 0,
			b: 1,
			c: 2,
			d: 3,
		});
		expect(xs).toBe(1);
		expect(max).toBe(2);
	});

	test("nested pipe interrupted in the middle resumes inside it", async () => {
		const runs = { raw: 0, normalize: 0, select: 0 };
		let fail = true;
		const enrich = pipe<number, number>("enrich")(
			{
				raw: (s) => {
					runs.raw++;
					return s.input * 10;
				},
			},
			{
				normalize: (s) => {
					runs.normalize++;
					if (fail) throw new Error("x");
					return s.raw + 1;
				},
			},
		);
		const p = pipe<number>("p")(
			{
				profile: {
					pipe: enrich,
					from: (s) => {
						runs.select++;
						return s.input;
					},
				},
			},
			{ done: (s) => s.profile },
		);
		const snapshot = await failedSnapshot<SnapshotData>(
			p.run(2, { onSnapshot: () => {} }),
		);
		expect(snapshot.at).toBe("profile");
		fail = false;
		const { result, lines } = resumeWith(p, roundTrip(snapshot));
		expect(await result).toBe(21);
		expect(runs).toEqual({ raw: 1, normalize: 2, select: 2 });
		expect(lines()).toEqual([
			"run:start resumed",
			"start profile",
			"end profile/raw restored",
			"start profile/normalize",
			"end profile/normalize ok",
			"end profile ok",
			"start done",
			"end done ok",
			"run:end",
		]);
	});

	test("strategy in progress keeps the chosen case even if the selector would now choose another", async () => {
		let method: "pix" | "card" = "card";
		const runs = { auth: 0, capture: 0, pix: 0 };
		let fail = true;
		const pay = pipe<number, string>("pay")(
			{
				auth: (s) => {
					runs.auth++;
					return `tk${s.input}`;
				},
			},
			{
				capture: (s) => {
					runs.capture++;
					if (fail) throw new Error("x");
					return `ok:${s.auth}`;
				},
			},
		);
		const p = pipe<number>("p")({
			payment: {
				strategy: () => method,
				cases: {
					pix: () => {
						runs.pix++;
						return "pix";
					},
					card: { pipe: pay, from: (s) => s.input },
				},
			},
		});
		const snapshot = await failedSnapshot<SnapshotData>(
			p.run(1, { onSnapshot: () => {} }),
		);
		method = "pix";
		fail = false;
		const { result, lines } = resumeWith(p, roundTrip(snapshot));
		expect(await result).toBe("ok:tk1");
		expect(runs).toEqual({ auth: 1, capture: 2, pix: 0 });
		expect(lines()).toContain("choice payment card");
		expect(lines()).toContain("end payment:card/auth restored");
	});

	test("strategy with nothing done in the chosen case calls the selector again", async () => {
		let method: "pix" | "card" = "card";
		let fail = true;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				payment: {
					strategy: () => method,
					cases: {
						pix: () => "pix",
						card: () => {
							if (fail) throw new Error("x");
							return "card";
						},
					},
				},
			},
		);
		const snapshot = await failedSnapshot(p.run(1, { onSnapshot: () => {} }));
		method = "pix";
		fail = false;
		expect(await p.resume(snapshot as never)).toBe("pix");
	});

	test("when in progress keeps running its target", async () => {
		let flag = true;
		let fail = true;
		const runs = { x: 0, y: 0 };
		const inner = pipe<unknown, number>("inner")(
			{
				x: () => {
					runs.x++;
					return 1;
				},
			},
			{
				y: (s) => {
					runs.y++;
					if (fail) throw new Error("x");
					return s.x + 1;
				},
			},
		);
		const p = pipe<number>("p")({
			review: { when: () => flag, run: inner },
		});
		const snapshot = await failedSnapshot(p.run(1, { onSnapshot: () => {} }));
		flag = false;
		fail = false;
		expect(await p.resume(roundTrip(snapshot) as never)).toBe(2);
		expect(runs).toEqual({ x: 1, y: 2 });
	});

	test("snapshot: false step runs again on resume, and later restored steps keep their values", async () => {
		const runs = { token: 0, b: 0 };
		let fail = true;
		const p = pipe<number>("p")(
			{
				token: {
					run: () => {
						runs.token++;
						return `t${runs.token}`;
					},
					snapshot: false,
				},
			},
			{
				b: (s) => {
					runs.b++;
					return `b:${s.token}`;
				},
			},
			{
				c: (s) => {
					if (fail) throw new Error("x");
					return `${s.token} ${s.b}`;
				},
			},
		);
		const snapshot = await failedSnapshot<SnapshotData>(
			p.run(1, { onSnapshot: () => {} }),
		);
		expect(Object.keys(snapshot.state)).toEqual(["b"]);
		fail = false;
		expect(await p.resume(roundTrip(snapshot) as never)).toBe("t2 b:t1");
		expect(runs).toEqual({ token: 2, b: 1 });
	});

	test("retried nested pipe: resume continues the interrupted attempt", async () => {
		const runs = { x: 0, y: 0 };
		const attempts: number[] = [];
		let fail = 2;
		const inner = pipe<number, number>("inner")(
			{
				x: (s) => {
					runs.x++;
					return s.input;
				},
			},
			{
				y: (s, ctx) => {
					runs.y++;
					attempts.push(ctx.attempt);
					if (fail-- > 0) throw new Error("y");
					return s.x + 1;
				},
			},
		);
		const p = pipe<number>("p")({
			n: { run: { pipe: inner, from: (s) => s.input }, retry: { times: 1 } },
		});
		const snapshot = await failedSnapshot<SnapshotData>(
			p.run(1, { onSnapshot: () => {} }),
		);
		expect(runs).toEqual({ x: 2, y: 2 });
		expect(Object.keys(snapshot.state)).toEqual(["n/x"]);
		expect(await p.resume(roundTrip(snapshot) as never)).toBe(2);
		expect(runs).toEqual({ x: 2, y: 3 });
		expect(attempts.at(-1)).toBe(1);
	});

	test("failure after resume: failureOf(error).snapshot carries restored values in their original encoded form", async () => {
		let encodes = 0;
		let decodes = 0;
		let fail = 2;
		const p = pipe<number>("p")(
			{
				a: {
					run: () => new Date(7),
					encode: (v: Date) => {
						encodes++;
						return v.getTime();
					},
					decode: (x: number) => {
						decodes++;
						return new Date(x);
					},
				},
			},
			{ b: () => 1 },
			{
				c: (): number => {
					if (fail-- > 0) throw new Error("c");
					return 3;
				},
			},
		);
		const first = await failedSnapshot<SnapshotData>(
			p.run(1, { onSnapshot: () => {} }),
		);
		expect(encodes).toBe(1);
		const second = await failedSnapshot<SnapshotData>(
			p.resume(roundTrip(first) as never, {
				onSnapshot: () => {},
			}) as Promise<unknown>,
		);
		expect(second.state).toEqual({ a: 7, b: 1 });
		expect(encodes).toBe(1);
		expect(decodes).toBe(1);
		expect(await p.resume(second as never)).toBe(3);
	});

	test("sync pipe resumes synchronously", () => {
		let fail = true;
		let snapshot: unknown;
		const p = pipe.sync<number, number>("p")(
			{ a: (s) => s.input + 1 },
			{
				b: (s) => {
					if (fail) throw new Error("x");
					return s.a * 2;
				},
			},
		);
		try {
			p.run(1, { onSnapshot: () => {} });
		} catch (error) {
			snapshot = failureOf(error)?.snapshot;
		}
		fail = false;
		const out: number = p.resume(snapshot as never);
		expect(out).toBe(4);
	});

	test("resume with replace and clock passes them to the executor", async () => {
		let fail = true;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				b: {
					run: (): number => {
						if (fail) throw new Error("x");
						return 1;
					},
					retry: { times: 1, delay: 1000 },
				},
			},
			{ c: (s) => s.b },
		);
		const snapshot = await failedSnapshot<Snapshot<typeof p>>(
			p.run(1, {
				onSnapshot: () => {},
				clock: manualClock(),
				replace: {
					b: () => {
						throw new Error("replaced");
					},
				},
			}),
		);
		fail = false;
		const clock = manualClock();
		const result = p.resume(snapshot, { clock, replace: { c: () => 42 } });
		expect(await result).toBe(42);
	});
});

describe("at least once and idempotency", () => {
	test("at-least-once: a step whose effect happened but whose snapshot was not saved runs again", async () => {
		const saved: SnapshotData[] = [];
		const runs = { a: 0, b: 0 };
		const p = pipe<number>("p")(
			{
				a: () => {
					runs.a++;
					return 1;
				},
			},
			{
				b: () => {
					runs.b++;
					return 2;
				},
			},
			{ c: (s) => s.a + s.b },
		);
		const crash = new Error("crash");
		await rejection(
			p.run(1, {
				onSnapshot: (s) => {
					if (s.at === "c") throw crash;
					saved.push(s as SnapshotData);
				},
			}),
		);
		expect(saved.map((s) => s.at)).toEqual(["b"]);
		expect(await p.resume(roundTrip(saved[0]) as never)).toBe(3);
		expect(runs).toEqual({ a: 1, b: 2 });
	});

	test("idempotency: ctx.runId and ctx.path are the same on resume", async () => {
		const done = new Set<string>();
		let calls = 0;
		let effects = 0;
		const p = pipe<number>("p")(
			{ a: (s) => s.input },
			{
				charge: (_s, ctx) => {
					calls++;
					const key = `${ctx.runId}:${ctx.path}`;
					if (!done.has(key)) {
						done.add(key);
						effects++;
					}
					return key;
				},
			},
			{ after: (s) => s.charge },
		);
		const saved: unknown[] = [];
		await rejection(
			p.run(1, {
				runId: "r-9",
				onSnapshot: (s) => {
					if (s.at === "after") throw new Error("crash before saving");
					saved.push(s);
				},
			}),
		);
		expect(saved).toHaveLength(1);
		expect(await p.resume(roundTrip(saved[0]) as never)).toBe("r-9:charge");
		expect(calls).toBe(2);
		expect(effects).toBe(1);
	});
});

describe("types", () => {
	test("resume accepts Snapshot<P> and returns the output type", async () => {
		const p = pipe<{ id: string }, string>("p")(
			{ user: (s) => s.input.id },
			{
				stamp: {
					run: () => new Date(0),
					codec: codec(
						(v: Date) => v.toISOString(),
						(x: string) => new Date(x),
					),
				},
			},
			{ out: (s) => s.user },
		);
		let last: Snapshot<typeof p> | undefined;
		await p.run(
			{ id: "u" },
			{
				onSnapshot: (s) => {
					last = s;
					if (s.at === "out") {
						const encoded: string = s.state.stamp;
						expect(encoded).toBe("1970-01-01T00:00:00.000Z");
					}
				},
			},
		);
		const out: Promise<string> = p.resume(last as Snapshot<typeof p>);
		expect(await out).toBe("u");
		const other = pipe<number, string>("p")({ x: () => "x" });
		const otherSnapshot = {} as Snapshot<typeof other>;
		// @ts-expect-error a snapshot of a pipe with another entry
		p.resume(otherSnapshot).catch(() => {});
	});
	test("an undone node inside a nested pipe runs again on resume, with the steps around it restored", async () => {
		let runsX = 0;
		let runsY = 0;
		let shipped = false;
		const undone: number[] = [];
		const inner = pipe<number, number>("inner")(
			{
				x: (s) => {
					runsX++;
					return s.input * 2;
				},
			},
			{
				y: {
					run: (s) => {
						runsY++;
						return s.x + 1;
					},
					undo: (y: number) => {
						undone.push(y);
					},
				},
			},
		);
		const flow = pipe<number>("outer")(
			{ sub: { pipe: inner, from: (s) => s.input } },
			{
				ship: () => {
					if (!shipped) throw new Error("ship");
					return "shipped";
				},
			},
		);
		const error = await flow
			.run(5, { onSnapshot: () => undefined })
			.catch((e: unknown) => e);
		expect(undone).toEqual([11]);
		const snapshot = failureOf(error)?.snapshot as Snapshot<typeof flow>;
		shipped = true;
		const events: PipeEvent[] = [];
		expect(
			await flow.resume(snapshot, { observers: [(e) => events.push(e)] }),
		).toBe("shipped");
		expect([runsX, runsY]).toEqual([1, 2]);
		const ends = events.flatMap((e) =>
			e.type === "node:end" ? [`${e.path} ${e.status}`] : [],
		);
		expect(ends).toContain("sub/x restored");
		expect(ends).toContain("sub/y ok");
		expect(ends).toContain("sub ok");
	});
});

describe("admitted signals", () => {
	test("signals admitted ahead are not validated again by resume; a refused one marks phase signal", async () => {
		const validated: unknown[] = [];
		const flow = pipe<number, number>("ahead")(
			{
				w: {
					wait: {
						validate: (raw) => {
							validated.push(raw);
							if (typeof raw !== "number") throw new RangeError("nan");
							return raw * 10;
						},
					},
				},
			},
			{ after: (s) => s.w + 1 },
		);
		const parked = await flow.start(1);
		if (parked.status !== "suspended") throw new Error("expected suspended");
		const compiled = compiledOf(flow);
		const signals = { w: 2 };
		await admitAhead(compiled, signals, new Map([["w", 2]]));
		expect(await flow.resume(parked.snapshot, { signals })).toBe(21);
		expect(validated).toEqual([2]);
		const bad = { w: "x" };
		const error = await rejection(
			(async () => admitAhead(compiled, bad, new Map([["w", "x"]])))(),
		);
		expect(error).toBeInstanceOf(RangeError);
		expect(failureOf(error)).toEqual({
			pipe: "ahead",
			path: "w",
			attempt: 1,
			phase: "signal",
		});
		expect(takeAdmitted(bad)).toBeUndefined();
	});
});
