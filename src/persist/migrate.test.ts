import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError, failureOf } from "../domain/errors";
import type { SnapshotData } from "../domain/snapshot";
import { versionOf } from "../domain/version";
import type { AnyPipe } from "../types";

type Wait = { wait: { validate: (raw: unknown) => number } };
const approval: Wait = { wait: { validate: (raw) => Number(raw) } };

/** v1 of pipe "p": charge, then a wait, then total. */
const v1 = pipe<number, number>("p", { version: "1" })(
	{ charge: (s) => s.input * 2 },
	{ approval },
	{ total: (s) => s.charge + s.approval },
);

/** The snapshot a pipe is suspended with at its wait. */
async function suspended(p: {
	run(input: number): unknown;
}): Promise<SnapshotData> {
	try {
		await p.run(5);
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "suspended")
			return error.details.snapshot;
		throw error;
	}
	throw new Error("the pipe did not suspend");
}

/** charge renamed amount, in the state and in the trail. */
function renameCharge(s: SnapshotData): SnapshotData {
	const { charge, ...rest } = s.state;
	return {
		...s,
		state: { ...rest, amount: charge },
		trail: s.trail.map((t) =>
			t.path === "charge" ? { ...t, path: "amount" } : t,
		),
	};
}

/** v3 of "p" (charge became amount), with the given migrations; counts the runs of amount. */
function v3(migrate: Record<string, (s: SnapshotData) => SnapshotData>) {
	const ran: string[] = [];
	const p = pipe<number, number>("p", { version: "3", migrate })(
		{
			amount: (s) => {
				ran.push("amount");
				return s.input * 2;
			},
		},
		{ approval },
		{ total: (s) => s.amount + s.approval },
	);
	return { p, ran };
}

const resume = (p: AnyPipe, snapshot: unknown) =>
	Promise.resolve(
		p.resume(snapshot as never, { signals: { approval: 1 } }),
	).catch((e: unknown) => e);

const mismatchOf = (error: unknown) =>
	error instanceof EsteiraError && error.code === "snapshot-mismatch"
		? error.details
		: undefined;

describe("pipe(name, { migrate })", () => {
	test("a snapshot of v1 runs the chain 1 -> 2 -> 3 and resumes without running its done steps", async () => {
		const calls: string[] = [];
		const { p, ran } = v3({
			"1": (s) => {
				calls.push(`1 at ${s.version}`);
				return { ...renameCharge(s), version: "2" };
			},
			"2": (s) => {
				calls.push(`2 at ${s.version}`);
				return { ...s, version: "3" };
			},
		});
		expect(await resume(p, await suspended(v1))).toBe(11);
		expect(calls).toEqual(["1 at 1", "2 at 2"]);
		expect(ran).toEqual([]);
	});

	test("a migration may skip versions (1 -> 3)", async () => {
		const { p } = v3({ "1": (s) => ({ ...renameCharge(s), version: "3" }) });
		expect(await resume(p, await suspended(v1))).toBe(11);
	});

	test("the snapshot of the run carries the version it was migrated to", async () => {
		const { p } = v3({ "1": (s) => ({ ...renameCharge(s), version: "3" }) });
		const seen: string[] = [];
		await p.resume((await suspended(v1)) as never, {
			signals: { approval: 1 },
			onSnapshot: (s) => {
				seen.push(s.version);
			},
		});
		expect(new Set(seen)).toEqual(new Set(["3"]));
	});

	test("a missing step of the chain ends in the usual version mismatch", async () => {
		const { p } = v3({ "1": (s) => ({ ...renameCharge(s), version: "2" }) });
		const error = await resume(p, await suspended(v1));
		expect(mismatchOf(error)).toEqual({
			reason: "version",
			expected: "3",
			actual: "2",
		});
	});

	test("what a migration throws rises as it is, marked phase snapshot", async () => {
		const boom = new RangeError("cannot migrate");
		const { p } = v3({
			"1": () => {
				throw boom;
			},
		});
		const error = await resume(p, await suspended(v1));
		expect(error).toBe(boom);
		expect(failureOf(error)).toMatchObject({ pipe: "p", phase: "snapshot" });
	});

	test("a result that is not a snapshot is a shape mismatch, a promise included", async () => {
		const snapshot = await suspended(v1);
		const notOne = v3({ "1": () => ({ version: "3" }) as never }).p;
		expect(mismatchOf(await resume(notOne, snapshot))?.reason).toBe("shape");
		const later = v3({
			"1": ((s: SnapshotData) =>
				Promise.resolve({ ...s, version: "3" })) as never,
		}).p;
		const error = await resume(later, snapshot);
		expect(mismatchOf(error)?.reason).toBe("shape");
		expect((error as Error).message).toContain("synchronous");
	});

	test("a chain that does not move forward is a version mismatch", async () => {
		const snapshot = await suspended(v1);
		const same = v3({ "1": (s) => ({ ...s }) }).p;
		expect(mismatchOf(await resume(same, snapshot))).toMatchObject({
			reason: "version",
			actual: "1",
		});
		const cycle = v3({
			"1": (s) => ({ ...s, version: "2" }),
			"2": (s) => ({ ...s, version: "1" }),
		}).p;
		expect(mismatchOf(await resume(cycle, snapshot))?.reason).toBe("version");
	});

	test("a migration cannot change the pipe of the snapshot, nor resume a snapshot of another pipe", async () => {
		const snapshot = await suspended(v1);
		const renamed = v3({
			"1": (s) => ({ ...s, pipe: "other", version: "3" }),
		}).p;
		expect(mismatchOf(await resume(renamed, snapshot))).toEqual({
			reason: "pipe",
			expected: "p",
			actual: "other",
		});
		const calls: string[] = [];
		const { p } = v3({
			"1": (s) => {
				calls.push("1");
				return s;
			},
		});
		const foreign = { ...snapshot, pipe: "q" };
		expect(mismatchOf(await resume(p, foreign))?.reason).toBe("pipe");
		expect(calls).toEqual([]); // the pipe is checked before any migration runs
	});

	test("a sync pipe migrates too", () => {
		const old = pipe.sync<number, number>("s")(
			{ charge: (s) => s.input * 2 },
			{ approval },
		);
		let snapshot: SnapshotData | undefined;
		try {
			old.run(5);
		} catch (error) {
			if (error instanceof EsteiraError && error.code === "suspended")
				snapshot = error.details.snapshot;
		}
		const from = versionOf(compiledOf(old));
		expect(from).toMatch(/^1:/);
		const next = pipe.sync<number, number>("s", {
			version: "2",
			// The key is the structural hash old snapshots carry.
			migrate: { [from]: (s) => ({ ...renameCharge(s), version: "2" }) },
		})(
			{ amount: (s) => s.input * 2 },
			{ approval },
			{ total: (s) => s.amount + s.approval },
		);
		expect(next.resume(snapshot as never, { signals: { approval: 1 } })).toBe(
			11,
		);
	});

	test("pipe.cancel migrates the snapshot before it compensates", async () => {
		const undone: unknown[] = [];
		const old = pipe<number, number>("c", { version: "1" })(
			{
				charge: {
					run: (s) => s.input * 2,
					undo: (v: number) => undone.push(`old ${v}`),
				},
			},
			{ approval },
		);
		const next = pipe<number, number>("c", {
			version: "2",
			migrate: { "1": (s) => ({ ...renameCharge(s), version: "2" }) },
		})(
			{
				amount: {
					run: (s) => s.input * 2,
					undo: (v: number) => undone.push(`new ${v}`),
				},
			},
			{ approval },
		);
		const result = await next.cancel((await suspended(old)) as never);
		expect(result).toEqual({ compensated: ["amount"], failed: [] });
		expect(undone).toEqual(["new 10"]);
	});

	test("migrate is not part of the JSON spec: the spec loads with the same version", () => {
		const { p } = v3({ "1": (s) => ({ ...s, version: "3" }) });
		const spec = p.toJSON();
		expect(JSON.stringify(spec)).not.toContain("migrate");
		expect(spec.version).toBe("3");
	});
});
