import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";
import { memoryEvents, memoryStore } from "../testing";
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
