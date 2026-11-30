import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { failureOf } from "../domain/errors";
import { execute } from "./driver-async";
import { executeSync } from "./driver-sync";
import { chain, recover, tryChain } from "./util";

class Boom extends Error {}

describe("engine edges", () => {
	test("an abort from the gate stops the node before it starts, phase abort", async () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		const p = pipe<number>("p")({ a: (s) => s.input + 1 });
		const running = execute(
			compiledOf(p),
			1,
			{ signal: controller.signal },
			{ gate: () => controller.abort(reason) },
		);
		await expect(running).rejects.toBe(reason);
		expect(failureOf(reason)).toMatchObject({ path: "a", phase: "abort" });
	});

	test("a queued branch does not start once the run is aborted", async () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		const started: string[] = [];
		const p = pipe<number>("p")({
			parallel: {
				a: async () => {
					started.push("a");
					controller.abort(reason);
					return 1;
				},
				b: () => {
					started.push("b");
					return 2;
				},
			},
			concurrency: 1,
		});
		const running = execute(compiledOf(p), 0, { signal: controller.signal });
		await expect(running).rejects.toBe(reason);
		expect(started).toEqual(["a"]);
		expect(failureOf(reason)).toMatchObject({ path: "b", phase: "abort" });
	});

	test("sync: an abort inside a branch stops the next branch", () => {
		const controller = new AbortController();
		const reason = new Boom("stop");
		const p = pipe.sync<number>("p")({
			parallel: {
				a: () => {
					controller.abort(reason);
					return 1;
				},
				b: () => 2,
			},
		});
		expect(() =>
			executeSync(compiledOf(p), 0, { signal: controller.signal }),
		).toThrow(reason);
		expect(failureOf(reason)).toMatchObject({ path: "b", phase: "abort" });
	});

	test("an error thrown by retry.when fails the node with phase step", async () => {
		const thrown = new Boom("when");
		const p = pipe<number>("p")({
			a: {
				run: () => {
					throw new Boom("first");
				},
				retry: {
					times: 2,
					when: () => {
						throw thrown;
					},
				},
			},
		});
		await expect(execute(compiledOf(p), 0, {})).rejects.toBe(thrown);
		expect(failureOf(thrown)).toMatchObject({ path: "a", phase: "step" });
	});
});

describe("Maybe helpers", () => {
	test("chain continues at once for a plain value and after a thenable settles", async () => {
		expect(chain(1, (n) => n + 1)).toBe(2);
		await expect(chain(Promise.resolve(1), (n) => n + 1)).resolves.toBe(2);
	});

	test("tryChain sends errors, thrown or rejected, to onError", async () => {
		const boom = new Boom("x");
		const onError = (error: unknown) => (error === boom ? "caught" : "other");
		expect(
			tryChain(
				() => {
					throw boom;
				},
				() => "value",
				onError,
			),
		).toBe("caught");
		await expect(
			tryChain(
				() => Promise.reject(boom),
				() => "value",
				onError,
			),
		).resolves.toBe("caught");
		expect(recover<unknown>(() => 3, onError)).toBe(3);
	});
});
