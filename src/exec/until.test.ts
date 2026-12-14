/** retry.until: polling until the output satisfies a predicate. */
import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";
import { recordEvents } from "../testing/record";

type Status = { done: boolean; n: number };

class Boom extends Error {}

describe("retry.until", () => {
	test("retries while the output is refused and gives the first accepted one", async () => {
		const seen: number[] = [];
		const p = pipe<number>("poll")({
			status: {
				run: (_s, ctx): Status => {
					seen.push(ctx.attempt);
					return { done: ctx.attempt === 3, n: ctx.attempt };
				},
				retry: { times: 5, until: (st: Status) => st.done },
			},
		});
		expect(await p.run(0)).toEqual({ done: true, n: 3 });
		expect(seen).toEqual([1, 2, 3]);
	});

	test("fails with unmet once no attempt is left", async () => {
		const p = pipe<number>("poll")({
			status: {
				run: (): Status => ({ done: false, n: 0 }),
				retry: { times: 2, until: (st: Status) => st.done },
			},
		});
		const error = await p.run(0).catch((e) => e);
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error.code).toBe("unmet");
		expect(error.details).toEqual({ path: "status", attempts: 3 });
		expect(error.message).toContain("after 3 attempts");
		expect(failureOf(error)?.path).toBe("status");
	});

	test("with times 0 a refused output fails at once", () => {
		const p = pipe.sync<number>("poll")({
			status: {
				run: () => 1,
				retry: { times: 0, until: (n: number) => n > 1 },
			},
		});
		expect(() => p.run(0)).toThrow(EsteiraError);
	});

	test("works in a sync pipe", () => {
		let calls = 0;
		const p = pipe.sync<number>("poll")({
			status: {
				run: () => ++calls,
				retry: { times: 4, until: (n: number) => n >= 3 },
			},
		});
		expect(p.run(0)).toBe(3);
	});

	test("waits the retry delay between polls", async () => {
		const at: number[] = [];
		const start = Date.now();
		const p = pipe<number>("poll")({
			status: {
				run: (_s, ctx) => {
					at.push(Date.now() - start);
					return ctx.attempt;
				},
				retry: { times: 2, delay: 20, until: (n: number) => n === 3 },
			},
		});
		expect(await p.run(0)).toBe(3);
		expect((at[2] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(35);
	});

	test("errors still go through when; a refused output is retried whatever when says", async () => {
		let calls = 0;
		const p = pipe<number>("poll")({
			status: {
				run: () => {
					calls++;
					if (calls === 2) throw new Boom("not retried");
					return calls;
				},
				retry: { times: 5, when: () => false, until: (n: number) => n > 5 },
			},
		});
		await expect(p.run(0)).rejects.toBeInstanceOf(Boom);
		expect(calls).toBe(2);
	});

	test("an unmet from a nested node is an error like any other for when", async () => {
		const inner = pipe<number>("inner")({
			x: { run: () => 0, retry: { times: 0, until: (n: number) => n > 0 } },
		});
		let attempts = 0;
		const p = pipe<number>("outer")({
			wrap: {
				run: { pipe: inner, from: (s) => s.input },
				retry: {
					times: 3,
					when: (e) => {
						attempts++;
						return !(e instanceof EsteiraError && e.code === "unmet");
					},
				},
			},
		});
		const error = await p.run(0).catch((e) => e);
		expect(error.code).toBe("unmet");
		expect(error.details.path).toBe("wrap/x");
		expect(attempts).toBe(1);
	});

	test("a refused attempt emits node:retry and ends error", async () => {
		const recorder = recordEvents();
		const p = pipe<number>("poll")({
			status: {
				run: (_s, ctx) => ctx.attempt,
				retry: { times: 2, until: (n: number) => n === 2 },
			},
		});
		await p.run(0, { observers: [recorder] });
		const retries = recorder.events.filter((e) => e.type === "node:retry");
		expect(retries).toHaveLength(1);
		expect(recorder.events.at(-1)?.type).toBe("run:end");
	});

	test("in a map, until applies to each item", async () => {
		const tries = new Map<string, number>();
		const p = pipe<string[]>("all")({
			items: {
				map: (s) => s.input,
				run: {
					run: (s: { input: string }) => {
						const n = (tries.get(s.input) ?? 0) + 1;
						tries.set(s.input, n);
						return n;
					},
					retry: { times: 3, until: (n: number) => n === 2 },
				},
			},
		});
		expect(await p.run(["a", "b"])).toEqual([2, 2]);
	});

	test("a map takes no retry.until of its own", () => {
		expect(() =>
			pipe<number[]>("bad")({
				all: {
					map: (s: { input: number[] }) => s.input,
					run: (s: { input: number }) => s.input,
					retry: { times: 1, until: () => true },
				} as never,
			}),
		).toThrow("a map takes no retry.until");
	});

	test("the declaration refuses an until that is not a function", () => {
		expect(() =>
			pipe<number>("bad")({
				a: { run: () => 1, retry: { times: 1, until: 3 } } as never,
			}),
		).toThrow(EsteiraError);
	});
});

test("what until throws fails the attempt with phase step", async () => {
	const p = pipe<number>("poll")({
		status: {
			run: () => 1,
			retry: {
				times: 0,
				until: (_n: number) => {
					throw new Boom("until broke");
				},
			},
		},
	});
	const error = await p.run(0).catch((e) => e);
	expect(error).toBeInstanceOf(Boom);
	expect(failureOf(error)).toMatchObject({ path: "status", phase: "step" });
});
