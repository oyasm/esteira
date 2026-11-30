import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";

describe("RunOptions.around", () => {
	test("wraps every node, groups and branches included, with NodeInfo and no values", async () => {
		const seen: string[] = [];
		const inner = pipe<number>("inner")({ raw: (s) => s.input });
		const p = pipe<number>("flow")(
			{ a: () => 1 },
			{ b: async (s) => s.a + 1 },
			{ parallel: { x: () => 10, y: async () => 20 } },
			{ when: { when: () => true, run: () => 5 } },
			{ nested: { pipe: inner, from: (s) => s.a } },
		);
		await p.run(0, {
			around: (node, next) => {
				seen.push(
					`${node.kind} ${node.path} ${node.name} ${node.pipe} ${node.attempt}`,
				);
				expect(typeof node.runId).toBe("string");
				expect(Object.keys(node).sort()).toEqual([
					"attempt",
					"kind",
					"name",
					"path",
					"pipe",
					"runId",
				]);
				return next();
			},
		});
		expect(seen).toContain("step a a flow 1");
		expect(seen).toContain("step b b flow 1");
		expect(seen.filter((l) => l.startsWith("parallel "))).toHaveLength(1);
		expect(seen.some((l) => l.startsWith("step x "))).toBe(true);
		expect(seen.some((l) => l.startsWith("when when "))).toBe(true);
		expect(seen).toContain("pipe nested nested flow 1");
		expect(seen).toContain("step nested/raw raw inner 1");
	});

	test("next() returns what the node returns, and the hook may replace it", async () => {
		let inner: unknown;
		const p = pipe<number>("p")({ a: async () => 7 });
		const out = await p.run(0, {
			around: (_node, next) => {
				inner = next();
				return inner;
			},
		});
		expect(inner).toBeInstanceOf(Promise);
		expect(out).toBe(7);
	});

	test("runs on every attempt, with the attempt number", async () => {
		const attempts: number[] = [];
		let calls = 0;
		const p = pipe<number>("p")({
			a: {
				run: () => {
					if (++calls < 3) throw new Error("again");
					return calls;
				},
				retry: { times: 2 },
			},
		});
		await p.run(0, {
			around: (node, next) => {
				attempts.push(node.attempt);
				return next();
			},
		});
		expect(attempts).toEqual([1, 2, 3]);
	});

	test("an error thrown by the hook is the error of the node", async () => {
		const boom = new Error("hook");
		const p = pipe<number>("p")({ a: () => 1 });
		const e = await p
			.run(0, {
				around: () => {
					throw boom;
				},
			})
			.catch((x) => x);
		expect(e).toBe(boom);
		expect(failureOf(e)).toMatchObject({ path: "a", phase: "step" });
	});

	test("an error from next() keeps the mark of where it started", async () => {
		const boom = new Error("inner");
		const inner = pipe<number>("inner")({
			bad: (): number => {
				throw boom;
			},
		});
		const p = pipe<number>("p")({
			outer: { pipe: inner, from: (s) => s.input },
		});
		const e = await p.run(0, { around: (_n, next) => next() }).catch((x) => x);
		expect(e).toBe(boom);
		expect(failureOf(e)?.path).toBe("outer/bad");
	});

	test("sync pipe: a synchronous hook works, a promise is a sync-violation", () => {
		const p = pipe.sync<number>("s")({ a: () => 1 }, { b: (s) => s.a + 1 });
		const order: string[] = [];
		expect(
			p.run(0, {
				around: (n, next) => {
					order.push(n.path);
					return next();
				},
			}),
		).toBe(2);
		expect(order).toEqual(["a", "b"]);
		let error: unknown;
		try {
			p.run(0, { around: async (_n, next) => next() });
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(EsteiraError);
		expect((error as EsteiraError).code).toBe("sync-violation");
	});
});

describe("RunOptions.retry: false", () => {
	test("turns retry off for the whole run, nested nodes included", async () => {
		let calls = 0;
		const inner = pipe<number>("inner")({
			x: {
				run: (): number => {
					calls++;
					throw new Error("x");
				},
				retry: { times: 5 },
			},
		});
		const p = pipe<number>("p")({
			a: { pipe: inner, from: (s) => s.input },
		});
		await expect(p.run(0, { retry: false })).rejects.toThrow("x");
		expect(calls).toBe(1);
		calls = 0;
		await expect(p.run(0)).rejects.toThrow("x");
		expect(calls).toBeGreaterThan(1);
	});

	test("works in sync pipes", () => {
		let calls = 0;
		const p = pipe.sync<number>("s")({
			a: {
				run: (): number => {
					calls++;
					throw new Error("no");
				},
				retry: { times: 3 },
			},
		});
		expect(() => p.run(0, { retry: false })).toThrow("no");
		expect(calls).toBe(1);
	});
});

describe("frozen ctx", () => {
	test("mutating the ctx throws in strict mode", async () => {
		let error: unknown;
		const p = pipe<number>("p")({
			a: (_s, ctx) => {
				try {
					(ctx as { attempt: number }).attempt = 9;
				} catch (e) {
					error = e;
				}
				return Object.isFrozen(ctx);
			},
		});
		expect(await p.run(0)).toBe(true);
		expect(error).toBeInstanceOf(TypeError);
	});
});

describe("identity of user errors", () => {
	const boom = new Error("boom");
	test("run", async () => {
		const p = pipe<number>("p")({
			a: async (): Promise<number> => {
				throw boom;
			},
		});
		expect(await p.run(0).catch((e) => e)).toBe(boom);
	});
	test("parallel", async () => {
		const p = pipe<number>("p")({
			parallel: {
				a: async (): Promise<number> => {
					throw boom;
				},
				b: async () => 1,
			},
		});
		expect(await p.run(0).catch((e) => e)).toBe(boom);
	});
	test("retry", async () => {
		const p = pipe<number>("p")({
			a: {
				run: (): number => {
					throw boom;
				},
				retry: { times: 2 },
			},
		});
		expect(await p.run(0).catch((e) => e)).toBe(boom);
	});
});

describe("around next() guard", () => {
	test("a second next() throws TypeError and the step runs once", async () => {
		let runs = 0;
		const p = pipe<number>("p")({
			a: () => {
				runs++;
				return 1;
			},
		});
		const err = await p
			.run(0, {
				around: (_n, next) => {
					next();
					return next();
				},
			})
			.catch((e) => e);
		expect(String((err as Error).cause ?? err)).toContain("around called next() twice");
		expect(runs).toBe(1);
	});

	test("not calling next() short-circuits the node with the hook's value", async () => {
		let runs = 0;
		const p = pipe<number>("p")({
			a: () => {
				runs++;
				return 1;
			},
		});
		expect(await p.run(0, { around: () => 42 })).toBe(42);
		expect(runs).toBe(0);
	});
});

describe("ctx.trail", () => {
	test("is a read-only view of the live trail", async () => {
		let pushed: unknown;
		let length = -1;
		const p = pipe<number>("p")(
			{ a: () => 1 },
			{
				b: (_s, ctx) => {
					try {
						(ctx.trail as unknown[]).push({});
					} catch (e) {
						pushed = e;
					}
					length = ctx.trail.length;
					return 2;
				},
			},
		);
		expect(await p.run(0)).toBe(2);
		expect(pushed).toBeInstanceOf(TypeError);
		expect(length).toBeGreaterThan(0);
	});
});
