import { describe, expect, test } from "bun:test";
import { makeCheckout, order, pay } from "../checkout.fixtures";
import { pipe, useCases } from "../compose";
import { EsteiraError } from "../domain/errors";
import type { ParallelNode } from "../domain/node";
import { versionOf } from "../domain/version";
import type { Internal } from "../exec/hooks";
import {
	compiledOf,
	createPipe,
	createPipeFactory,
	isPipe,
	type PipeUseCases,
} from "./pipe";

// Builds pipes whose declarations are invalid on purpose: no static types here.
const loose = pipe as unknown as ((
	name: string,
) => (...stages: unknown[]) => unknown) & {
	sync: (name: string) => (...stages: unknown[]) => unknown;
};

function declarationError(fn: () => unknown): {
	code: string;
	path: string;
	pipe: string;
} {
	try {
		fn();
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "declaration")
			return {
				code: error.details.code,
				path: error.details.path,
				pipe: error.details.pipe,
			};
		throw error;
	}
	throw new Error("did not throw");
}

/** A pipe factory over the composition root's use cases, with some replaced. */
function use(overrides: Partial<PipeUseCases>) {
	return createPipeFactory({ ...useCases, ...overrides });
}

describe("declaration", () => {
	test("pipe(name)(...) is an async pipe; pipe.sync(name)(...) is sync", () => {
		const a = pipe<number>("a")({ x: (s) => s.input });
		const b = pipe.sync<number>("b")({ x: (s) => s.input });
		expect(a.name).toBe("a");
		expect(a.mode).toBe("async");
		expect(b.mode).toBe("sync");
		expect(isPipe(a)).toBe(true);
		expect(isPipe({})).toBe(false);
		expect(Object.isFrozen(a)).toBe(true);
	});

	test("pipe rejects an empty name and a pipe without stages", () => {
		expect(declarationError(() => pipe("")).code).toBe("invalid-pipe-name");
		expect(declarationError(() => pipe.sync("")).code).toBe(
			"invalid-pipe-name",
		);
		expect(declarationError(() => loose("p")()).code).toBe("empty-pipe");
	});

	test("the implementation accepts more than 12 stages", () => {
		const stages = Array.from({ length: 30 }, (_, i) => ({
			[`s${i}`]: () => i,
		}));
		const p = createPipe("many", "async", stages, useCases);
		expect(compiledOf(p).root.stages).toHaveLength(30);
		expect(
			(loose("many")(...stages) as typeof p).describe().children,
		).toHaveLength(30);
	});

	test("a stage needs exactly one key, or { parallel }", () => {
		expect(declarationError(() => loose("p")({}))).toEqual({
			code: "stage-keys",
			path: "#1",
			pipe: "p",
		});
		expect(
			declarationError(() =>
				loose("p")({ a: () => 1 }, { b: () => 1, c: () => 2 }),
			).path,
		).toBe("#2");
		expect(declarationError(() => loose("p")(null)).code).toBe("stage-keys");
		expect(declarationError(() => loose("p")([() => 1])).code).toBe(
			"stage-keys",
		);
		expect(declarationError(() => loose("p")({ parallel: {} })).code).toBe(
			"stage-keys",
		);
		expect(
			declarationError(() =>
				loose("p")({ parallel: { a: () => 1 }, b: () => 2 }),
			).code,
		).toBe("stage-keys");
	});

	test("duplicates, reserved and malformed names fail with the right code and path", () => {
		expect(
			declarationError(() => loose("p")({ a: () => 1 }, { a: () => 2 })),
		).toEqual({
			code: "duplicate-name",
			path: "a",
			pipe: "p",
		});
		expect(
			declarationError(() =>
				loose("p")({ a: () => 1 }, { parallel: { b: () => 1, a: () => 2 } }),
			).code,
		).toBe("duplicate-name");
		expect(declarationError(() => loose("p")({ input: () => 1 })).code).toBe(
			"reserved-name",
		);
		expect(declarationError(() => loose("p")({ "a/b": () => 1 }))).toEqual({
			code: "invalid-name",
			path: "a/b",
			pipe: "p",
		});
		expect(
			declarationError(() =>
				loose("p")({ z: { strategy: () => "x", cases: { "a:b": () => 1 } } }),
			).path,
		).toBe("z:a:b");
	});

	test("the names of a nested pipe are checked in that pipe, under the mount path", () => {
		const inner = pipe<number>("inner")({ a: (s) => s.input });
		const outer = pipe<number>("outer")(
			{ a: () => 1 },
			{ b: { pipe: inner, from: (s) => s.input } },
		);
		expect(compiledOf(outer).byPath.has("b/a")).toBe(true);
	});

	test("concurrency must be an integer >= 1", () => {
		for (const concurrency of [0, 1.5, "2"]) {
			expect(
				declarationError(() =>
					loose("p")({ parallel: { a: () => 1 }, concurrency }),
				).code,
			).toBe("invalid-option");
		}
		expect(
			(
				compiledOf(
					loose("p")({ parallel: { a: () => 1 }, concurrency: 2 }) as never,
				).root.stages?.[0] as ParallelNode | undefined
			)?.concurrency,
		).toBe(2);
	});

	test("nodes are recognized by key and invalid ones are rejected", () => {
		expect(declarationError(() => loose("p")({ a: 1 })).code).toBe(
			"invalid-node",
		);
		expect(declarationError(() => loose("p")({ a: { foo: 1 } })).code).toBe(
			"invalid-node",
		);
		expect(
			declarationError(() =>
				loose("p")({ a: { run: () => 1, when: () => true, then: () => 1 } }),
			).code,
		).toBe("invalid-node");
		expect(
			declarationError(() => loose("p")({ a: { run: () => 1, retries: 2 } }))
				.code,
		).toBe("invalid-option");
		expect(declarationError(() => loose("p")({ a: { pipe: {} } })).code).toBe(
			"invalid-node",
		);
		expect(
			declarationError(() => loose("p")({ a: { pipe: pay, from: 1 } })).code,
		).toBe("invalid-node");
		expect(declarationError(() => loose("p")({ a: { run: 1 } })).code).toBe(
			"invalid-node",
		);
		expect(
			declarationError(() => loose("p")({ a: { when: () => true } })).code,
		).toBe("invalid-node");
		expect(
			declarationError(() => loose("p")({ a: { when: 1, run: () => 1 } })).code,
		).toBe("invalid-node");
		expect(
			declarationError(() =>
				loose("p")({ a: { strategy: () => "x", cases: {} } }),
			).code,
		).toBe("empty-cases");
		expect(
			declarationError(() =>
				loose("p")({
					a: {
						strategy: () => "x",
						cases: { otherwise: () => 1 },
						otherwise: () => 2,
					},
				}),
			).code,
		).toBe("otherwise-conflict");
		expect(
			declarationError(() =>
				loose("p")({ a: { strategy: () => "x", cases: { b: 1 } } }),
			).path,
		).toBe("a:b");
	});

	test("policy options are validated", () => {
		const bad = [
			{ retry: { times: -1 } },
			{ retry: { times: 1.5 } },
			{ retry: { times: 1, delay: -1 } },
			{ retry: { times: 1, when: 1 } },
			{ retry: { times: 1, extra: 1 } },
			{ retry: 3 },
			{ timeout: 0 },
			{ timeout: Number.POSITIVE_INFINITY },
			{ capture: true },
			{ encode: (v: unknown) => v },
			{ encode: (v: unknown) => v, decode: 1 },
			{ codec: { encode: (v: unknown) => v } },
			{
				codec: { encode: (v: unknown) => v, decode: (v: unknown) => v },
				encode: (v: unknown) => v,
			},
			{ snapshot: true },
		];
		for (const options of bad) {
			expect(
				declarationError(() => loose("p")({ a: { run: () => 1, ...options } }))
					.code,
			).toBe("invalid-option");
		}
		const ok = loose("p")({
			a: {
				run: () => 1,
				retry: { times: 0, delay: (n: number) => n },
				timeout: 5,
				capture: (v: unknown) => v,
				snapshot: false,
			},
		});
		expect(isPipe(ok)).toBe(true);
	});

	test("sync pipes reject timeout, retry.delay and concurrency, also inside cases, when and branches", () => {
		expect(
			declarationError(() =>
				loose.sync("s")({ a: { run: () => 1, timeout: 5 } }),
			).code,
		).toBe("sync-timeout");
		expect(
			declarationError(() =>
				loose.sync("s")({ a: { run: () => 1, retry: { times: 1, delay: 1 } } }),
			).code,
		).toBe("sync-delay");
		expect(
			declarationError(() =>
				loose.sync("s")({ parallel: { a: () => 1 }, concurrency: 2 }),
			).code,
		).toBe("sync-concurrency");
		expect(
			declarationError(() =>
				loose.sync("s")({
					z: {
						strategy: () => "a",
						cases: { a: { run: () => 1, timeout: 1 } },
					},
				}),
			),
		).toEqual({ code: "sync-timeout", path: "z:a", pipe: "s" });
		expect(
			declarationError(() =>
				loose.sync("s")({
					w: { when: () => true, run: () => 1, timeout: 1 },
				}),
			).code,
		).toBe("sync-timeout");
		expect(
			declarationError(() =>
				loose.sync("s")({ parallel: { a: { run: () => 1, timeout: 1 } } }),
			).path,
		).toBe("a");
	});

	test("sync pipes reject async functions and async pipes; async pipes accept sync pipes", () => {
		expect(
			declarationError(() => loose.sync("s")({ a: async () => 1 })).code,
		).toBe("async-in-sync");
		expect(
			declarationError(() =>
				loose.sync("s")({ a: { when: async () => true, run: () => 1 } }),
			).code,
		).toBe("async-in-sync");
		expect(
			declarationError(() =>
				loose.sync("s")({ a: { pipe: pay, from: () => order } }),
			).code,
		).toBe("async-in-sync");
		expect(
			declarationError(() => loose.sync("s")({ a: { run: pay } })).code,
		).toBe("async-in-sync");
		const inner = pipe.sync<number>("inner")({ x: (s) => s.input });
		expect(
			isPipe(
				pipe<number>("outer")({ a: { pipe: inner, from: (s) => s.input } }),
			),
		).toBe(true);
	});

	test("describe returns the same object on every call (compiled once)", () => {
		const p = makeCheckout();
		expect(p.describe()).toBe(p.describe());
	});
});

describe("delegation to the use cases", () => {
	test("run passes the compiled pipe, input, options and the prepared internal to execute", async () => {
		const calls: unknown[][] = [];
		const factory = use({
			execute: async (...args) => {
				calls.push(args);
				return "out";
			},
		});
		const p = factory<typeof order>("pay")({ a: (s) => s.input.total });
		const options = { runId: "r" };
		expect((await p.run(order, options)) as unknown).toBe("out");
		expect(calls[0]?.[0]).toBe(compiledOf(p));
		expect(calls[0]?.[1]).toEqual(order);
		expect(calls[0]?.[2]).toBe(options);
		expect(calls[0]?.[3]).toEqual({});
	});

	test("run of a sync pipe calls executeSync and returns its value without a Promise", () => {
		const factory = use({ executeSync: (_c, input) => (input as number) * 2 });
		const p = factory.sync<number, number>("s")({ a: (s) => s.input });
		expect(p.run(21)).toBe(42);
	});

	test("each pipe keeps the use cases of the factory that declared it", () => {
		const one = use({ executeSync: () => 1 });
		const two = use({ executeSync: () => 2 });
		const a = one.sync<number, number>("a")({ x: (s) => s.input });
		const b = two.sync<number, number>("b")({ x: (s) => s.input });
		const c = pipe.sync<number, number>("c")({ x: (s) => s.input + 10 });
		expect([a.run(0), b.run(0), c.run(0)]).toEqual([1, 2, 10]);
	});

	test("runFrom passes startAt and uses state.input as input", async () => {
		let seen: { input: unknown; internal?: Internal } | undefined;
		const factory = use({
			execute: async (_c, input, _o, internal) => {
				seen = { input, internal };
			},
		});
		const p = factory<{ userId: string }>("checkout")(
			{ user: (s) => ({ id: s.input.userId }) },
			{ orders: (s) => [s.user.id] },
		);
		const state = { input: { userId: "u" }, user: { id: "u" } };
		await p.runFrom("orders", state);
		expect(seen?.input).toEqual({ userId: "u" });
		expect(seen?.internal?.startAt).toEqual({ path: "orders", state });
	});

	test("runFrom rejects a path that is not a top-level step", () => {
		const p = makeCheckout();
		for (const path of [
			"profile/raw",
			"payment:card",
			"(profile+orders)",
			"nope",
			"",
		]) {
			expect(() =>
				p.runFrom(path as never, { input: { userId: "u" } } as never),
			).toThrow(RangeError);
		}
	});

	test("resume, toJSON and pipe.fromJSON delegate to the use cases", () => {
		let p: unknown;
		const factory = use({
			resume: (c, snapshot) => [c, snapshot],
			toJSON: (c) => ({ name: c.name, stages: [] }),
			fromJSON: () => p as never,
		});
		const declared = factory<number>("pay")({ a: (s) => s.input });
		p = declared;
		expect(declared.resume({ at: null } as never)).toEqual([
			compiledOf(declared),
			{ at: null },
		] as never);
		expect(declared.toJSON()).toEqual({ name: "pay", stages: [] });
		expect(factory.fromJSON({ name: "x", stages: [] }, {})).toBe(p as never);
	});

	test("pipe.fromJSON declares with the use cases of its own factory", () => {
		const factory = use({
			executeSync: () => "mine",
			fromJSON: (_spec, _registry, declare) =>
				declare("j", "sync", [{ a: () => 1 }]),
		});
		const p = factory.fromJSON({ name: "j", mode: "sync", stages: [] }, {});
		expect(p.run(0)).toBe("mine");
	});

	test("run with a declared parent forwards it in the options", async () => {
		let options: unknown;
		const factory = use({
			execute: async (_c, _i, o) => {
				options = o;
			},
		});
		const enrich = factory<number, unknown, { user: string }>("enrich")({
			a: (s) => s.input,
		});
		await enrich.run(1, { parent: { user: "u" } });
		expect(options).toEqual({ parent: { user: "u" } });
	});
});

describe("pipe options", () => {
	const declaredWith = (options: unknown) =>
		declarationError(() =>
			(
				pipe as unknown as (
					n: string,
					o: unknown,
				) => (...s: unknown[]) => unknown
			)(
				"p",
				options,
			)({ a: () => 1 }),
		);

	test("version must be a non-empty string; other keys are refused", () => {
		expect(declaredWith({ version: "" }).code).toBe("invalid-option");
		expect(declaredWith({ version: 1 }).code).toBe("invalid-option");
		expect(declaredWith({ other: 1 }).code).toBe("invalid-option");
		expect(declaredWith(null).code).toBe("invalid-option");
	});

	test("migrate must map non-empty versions to functions, without the version of the pipe", () => {
		const step = (s: unknown) => s;
		for (const migrate of [5, null, [], () => 1, { "1": 2 }, { "": step }])
			expect(declaredWith({ migrate }).code).toBe("invalid-option");
		expect(declaredWith({ version: "7", migrate: { "7": step } }).code).toBe(
			"invalid-option",
		);
		const hash = versionOf(compiledOf(pipe("p")({ a: () => 1 })));
		expect(declaredWith({ migrate: { [hash]: step } }).code).toBe(
			"invalid-option",
		);
		const ok = pipe("p", { version: "2", migrate: { "1": (s) => s } })({
			a: () => 1,
		});
		expect(isPipe(ok)).toBe(true);
	});

	test("the version is kept with the compiled pipe; without it nothing changes", () => {
		const a = pipe.sync<number>("p", { version: "7" })({ a: (s) => s.input });
		const b = pipe.sync<number>("p")({ a: (s) => s.input });
		const c = pipe.sync<number>("p", {})({ a: (s) => s.input });
		expect(a.toJSON()).toMatchObject({ version: "7" });
		expect("version" in b.toJSON()).toBe(false);
		expect(c.toJSON()).toEqual(b.toJSON());
		expect(a.run(3)).toBe(3);
	});
});
