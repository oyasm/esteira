import { describe, expect, test } from "bun:test";
import { fromJSON as load, pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import type { PipeSpec, Registry } from "../types";
import { toJSON } from "./serialize";

/** fromJSON with the loose signature of spec/build's fromJSON. */
const fromJSON = (spec: unknown, registry: Registry) =>
	load(spec as PipeSpec, registry);

const reg = (): Registry => ({
	functions: { two: (v: unknown, c: unknown) => [v, typeof c] },
	retryWhen: { often: (e: unknown) => e instanceof Error },
});

describe("fromJSON: retry.when and two-argument functions", () => {
	test("retry.when is read from the registry and survives toJSON", async () => {
		let calls = 0;
		const registry: Registry = {
			functions: {
				flaky: () => {
					calls++;
					if (calls < 2) throw new Error("again");
					return "ok";
				},
			},
			retryWhen: { often: (e: unknown) => e instanceof Error },
		};
		const spec = {
			name: "r",
			stages: [{ s: { use: "flaky", retry: { times: 2, when: "often" } } }],
		};
		const built = fromJSON(spec, registry);
		expect(await built.run(undefined)).toBe("ok");
		expect(calls).toBe(2);
		expect(toJSON(compiledOf(built))).toMatchObject({
			stages: [{ s: spec.stages[0]?.s }],
		});
	});
	test("a retryWhen name missing at run time retries nothing", async () => {
		const registry: Registry = {
			functions: {
				boom: () => {
					throw new Error("x");
				},
			},
			retryWhen: { often: () => true },
		};
		const built = fromJSON(
			{
				name: "r",
				stages: [{ s: { use: "boom", retry: { times: 1, when: "often" } } }],
			},
			registry,
		);
		delete (registry.retryWhen as Record<string, unknown>).often;
		await expect(built.run(undefined)).rejects.toThrow("x");
	});
	test("a function with ctx receives it", async () => {
		const built = fromJSON(
			{ name: "t", stages: [{ s: { use: "two" } }] },
			reg(),
		);
		const out = (await built.run(1)) as unknown[];
		expect(out[1]).toBe("object");
	});
});

describe("fromJSON: a mounted pipe without from", () => {
	test("receives the whole state", async () => {
		const sub = pipe("sub")({ a: () => 1 });
		const built = fromJSON(
			{ name: "m", stages: [{ s: { pipe: "sub" } }] },
			{ pipes: { sub } },
		);
		expect(await built.run(1)).toBeDefined();
	});
});

describe("toJSON: opaque cases", () => {
	test("a generated value function with a retry is opaque", () => {
		const built = fromJSON({ name: "v", stages: [{ s: { value: 1 } }] }, {});
		const fn = (compiledOf(built).root.stages[0] as { fn?: unknown }).fn;
		const wrapped = (
			pipe as unknown as (n: string) => (...s: unknown[]) => never
		)("w")({ s: { run: fn, retry: { times: 1 } } });
		const spec = toJSON(compiledOf(wrapped));
		expect(spec.stages[0]).toEqual({
			s: { opaque: "step", path: "s", reason: "function" },
		});
	});
	test("a retry.when that is not registered is opaque", () => {
		const p = (pipe as unknown as (n: string) => (...s: unknown[]) => never)(
			"w",
		)({
			s: { run: () => 1, retry: { times: 1, when: () => true } },
		});
		const spec = toJSON(compiledOf(p));
		expect(JSON.stringify(spec)).toContain("opaque");
	});
});
