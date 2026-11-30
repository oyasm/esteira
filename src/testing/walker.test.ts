import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { manualClock } from "../exec/clock";
import { deferred } from "./deferred";
import { CardDeclined, makeCheckout, type Orders } from "./fixtures";
import { recordEvents } from "./record";
import { walker } from "./walker";

const input = { userId: "u1" };

describe("walker (async)", () => {
	test("next runs one root step and returns path, output and state", async () => {
		// README: Testing
		const w = walker(makeCheckout(), input);
		const step = await w.next();
		expect(step.path).toBe("user");
		expect(step.output).toEqual({
			id: "u1",
			tenant: "t1",
			cardNumber: "4111111111111111",
		});
		expect(step.done).toBe(false);
		expect(Object.keys(step.state)).toEqual(["input", "user"]);
		expect(w.state.user?.id).toBe("u1");
		expect(w.done).toBe(false);
	});

	test("parallel stage: next returns the group path and a record of branch outputs", async () => {
		const w = walker(makeCheckout(), input);
		await w.next();
		const step = await w.next();
		expect(step.path).toBe("(profile+orders)");
		expect(step.output).toEqual({
			profile: { score: 80 },
			orders: { method: "pix", total: 10 },
		});
		expect(w.state.profile).toEqual({ score: 80 });
	});

	test("next on the last step returns done true and the pipe output", async () => {
		const w = walker(makeCheckout(), input);
		const paths: string[] = [];
		let step = await w.next();
		paths.push(step.path);
		while (!step.done) {
			step = await w.next();
			paths.push(step.path);
		}
		expect(paths).toEqual([
			"user",
			"(profile+orders)",
			"review",
			"payment",
			"receipt",
		]);
		expect(step.output).toEqual({ receipt: "u1:pix-1" });
		expect(w.output).toEqual({ receipt: "u1:pix-1" });
		expect(w.done).toBe(true);
	});

	test("next after done rejects", async () => {
		const w = walker(pipe<number, number>("one")({ a: (s) => s.input }), 1);
		expect((await w.next()).done).toBe(true);
		await expect(w.next()).rejects.toThrow("walker: run already finished");
	});

	test("until pauses before a root step; state has only previous keys", async () => {
		const w = walker(makeCheckout(), input);
		const pause = await w.until("payment");
		expect(pause.path).toBe("payment");
		expect(Object.keys(pause.state as object).sort()).toEqual([
			"input",
			"orders",
			"profile",
			"review",
			"user",
		]);
		expect(w.trail.some((entry) => entry.path.startsWith("payment"))).toBe(
			false,
		);
		const step = await w.next();
		expect(step.path).toBe("payment");
		expect(step.output).toEqual({ id: "pix-1", via: "pix" });
	});

	test("until a nested path pauses inside the nested pipe with its state", async () => {
		const w = walker(makeCheckout(), input);
		const pause = await w.until("profile/raw");
		expect(pause).toEqual({
			path: "profile/raw",
			state: {
				input: { id: "u1", tenant: "t1", cardNumber: "4111111111111111" },
			},
		});
		const step = await w.next();
		expect(step.path).toBe("(profile+orders)");
	});

	test("until a path inside a parallel branch lets the sibling continue", async () => {
		const orders = deferred<Orders>();
		const w = walker(
			makeCheckout({ fetchOrders: () => orders.promise }),
			input,
		);
		await w.until("profile/profile");
		orders.resolve({ method: "pix", total: 1 });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(w.trail.map((entry) => entry.path)).toContain("orders");
		expect(w.trail.map((entry) => entry.path)).not.toContain("profile");
	});

	test("until an unknown path rejects with TypeError", async () => {
		const w = walker(makeCheckout(), input);
		// @ts-expect-error not a path of the pipe
		await expect(w.until("nope")).rejects.toBeInstanceOf(TypeError);
	});

	test("until a path that is never reached rejects", async () => {
		const w = walker(makeCheckout(), input);
		await expect(w.until("payment:card/auth")).rejects.toThrow(
			'walker.until: "payment:card/auth" was not reached',
		);
		expect(w.done).toBe(true);
	});

	test("trail lists ended nodes in order with choice on strategies", async () => {
		const w = walker(makeCheckout(), input);
		while (!(await w.next()).done) {}
		expect(
			w.trail.map((e) => [e.path, e.status, e.attempts, e.choice ?? ""]),
		).toEqual([
			["user", "ok", 1, ""],
			["profile/raw", "ok", 1, ""],
			["orders", "ok", 1, ""],
			["profile/profile", "ok", 1, ""],
			["profile", "ok", 1, ""],
			["(profile+orders)", "ok", 1, ""],
			["review", "skipped", 1, ""],
			["payment:card", "skipped", 0, ""],
			["payment:pix", "ok", 1, ""],
			["payment", "ok", 1, "pix"],
			["receipt", "ok", 1, ""],
		]);
	});

	test("a failing step makes next reject with the original error", async () => {
		const w = walker(
			makeCheckout({
				findUser: () => {
					throw new CardDeclined("no user");
				},
			}),
			input,
		);
		const error = await w.next().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CardDeclined);
		expect(w.done).toBe(true);
		expect(w.error).toBe(error);
		await expect(w.next()).rejects.toThrow("walker: run already finished");
	});

	test("forwards events to user observers and honours capture", async () => {
		const rec = recordEvents();
		const w = walker(makeCheckout(), input, {
			observers: [rec],
			capture: {
				redact: (value, info) => (info.side === "input" ? "…" : value),
			},
		});
		await w.next();
		expect(rec.of("run:start")).toHaveLength(1);
		expect(rec.of("node:start")[0]?.input).toBe("…");
		expect(rec.of("node:end")[0]?.output).toMatchObject({ id: "u1" });
	});

	test("passes replace and clock through to the executor", async () => {
		const clock = manualClock(1000);
		let attempts = 0;
		const w = walker(
			makeCheckout({ fetchOrders: () => ({ method: "card", total: 5 }) }),
			input,
			{
				clock,
				replace: {
					"payment:card/capture": () => {
						attempts++;
						if (attempts < 2) throw new CardDeclined("once");
						return { id: "fake", via: "card" as const };
					},
				},
			},
		);
		await w.until("payment");
		const step = w.next();
		await clock.runAll();
		expect((await step).output).toEqual({ id: "fake", via: "card" });
		expect(attempts).toBe(2);
		expect(w.trail.find((e) => e.path === "payment:card")?.attempts).toBe(2);
	});

	test("a root step with retry pauses once", async () => {
		let calls = 0;
		const p = pipe<number, number>("retrying")(
			{
				flaky: {
					run: (s) => {
						calls++;
						if (calls < 3) throw new Error("again");
						return s.input;
					},
					retry: { times: 3 },
				},
			},
			{ after: (s) => s.flaky + 1 },
		);
		const w = walker(p, 1);
		const first = await w.next();
		expect(first).toMatchObject({ path: "flaky", output: 1, done: false });
		expect(calls).toBe(3);
		expect((await w.next()).path).toBe("after");
	});
});

describe("walker (sync)", () => {
	const make = (fail = false) =>
		pipe.sync<number, number>("sync")(
			{ a: (s) => s.input + 1 },
			{ parallel: { b: (s) => s.a * 2, c: (s) => s.a * 3 } },
			{
				d: (s) => {
					if (fail) throw new CardDeclined("sync");
					return s.b + s.c;
				},
			},
		);

	test("sync pipe: replays recorded steps with the same API", async () => {
		const w = walker(make(), 1);
		const a = await w.next();
		expect(a).toEqual({
			path: "a",
			output: 2,
			state: { input: 1, a: 2 },
			done: false,
		});
		expect(w.trail.map((e) => e.path)).toEqual(["a"]);
		const group = await w.next();
		expect(group.path).toBe("(b+c)");
		expect(group.output).toEqual({ b: 4, c: 6 });
		const d = await w.next();
		expect(d).toMatchObject({ path: "d", output: 10, done: true });
		expect(w.output).toBe(10);
	});

	test("sync pipe: until and errors", async () => {
		const w = walker(make(true), 1);
		const pause = await w.until("c");
		expect(pause).toEqual({ path: "c", state: { input: 1, a: 2 } });
		expect(w.state).toEqual({ input: 1, a: 2 });
		await expect(w.next()).resolves.toMatchObject({ path: "(b+c)" });
		const error = await w.next().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CardDeclined);
		expect(w.error).toBe(error);
		expect(w.done).toBe(true);
	});

	test("sync pipe: the whole run happens on the first call", async () => {
		const rec = recordEvents();
		const w = walker(make(), 1, { observers: [rec] });
		await w.next();
		expect(rec.of("run:end")).toHaveLength(1);
	});

	test("a wait without its signal: the walk stops with EsteiraError suspended", async () => {
		const flow = pipe<number, number>("waits")(
			{ a: (s) => s.input },
			{ b: { wait: { validate: (raw) => Number(raw) } } },
			{ c: (s) => s.a + s.b },
		);
		const w = walker(flow, 1);
		await expect(w.next()).resolves.toMatchObject({ path: "a" });
		const error = await w.next().catch((e: unknown) => e);
		expect(error).toMatchObject({ name: "EsteiraError", code: "suspended" });
		expect(w.done).toBe(true);
		expect(w.trail.map((e) => `${e.path} ${e.status}`)).toEqual([
			"a ok",
			"b suspended",
		]);
	});
});
