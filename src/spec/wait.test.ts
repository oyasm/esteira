import { describe, expect, test } from "bun:test";
import { fromJSON as load, pipe } from "../compose";
import { EsteiraError, failureOf } from "../domain/errors";
import type { PipeSpec, Registry } from "../types";
import { validateSpec } from "./validate";

const fromJSON = (spec: unknown, registry: Registry) =>
	load(spec as PipeSpec, registry);

const registry: Registry = {
	functions: {
		decision: (raw: { approved?: unknown }) => {
			if (typeof raw?.approved !== "boolean") throw new Error("bad decision");
			return raw.approved;
		},
		price: (line: { qty: number }) => line.qty * 10,
	},
};

const spec: PipeSpec = {
	name: "approvals-json",
	mode: "async",
	stages: [
		{
			approval: {
				wait: {
					data: { order: "$input.id", note: { $literal: "$raw" } },
					validate: "decision",
					deadline: 3600000,
				},
			},
		},
		{ out: { value: { id: "$input.id", approved: "$approval" } } },
	],
};

async function suspension(promise: unknown) {
	try {
		await promise;
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "suspended")
			return error.details;
		throw error;
	}
	throw new Error("did not suspend");
}

describe("wait in JSON", () => {
	test("loads, suspends with its data and deadline, resumes through validate and round-trips", async () => {
		const flow = fromJSON(spec, registry);
		expect(validateSpec(spec, registry)).toEqual([]);
		const clock = { now: () => 10, sleep: () => Promise.resolve() };
		const { snapshot, waits } = await suspension(
			flow.run({ id: "o1" }, { clock }),
		);
		expect(waits).toEqual([
			{
				path: "approval",
				token: expect.any(String),
				data: { order: "o1", note: "$raw" },
				deadline: 3600010,
			},
		]);
		expect(
			await flow.resume(snapshot as never, {
				signals: { approval: { approved: true } },
			}),
		).toEqual({ id: "o1", approved: true });
		const error = await Promise.resolve(
			flow.resume(snapshot as never, { signals: { approval: {} } }),
		).then(
			() => undefined,
			(e: unknown) => e,
		);
		expect((error as Error).message).toBe("bad decision");
		expect(failureOf(error)?.path).toBe("approval");
		expect(flow.toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
		expect(fromJSON(flow.toJSON(), registry).toJSON()).toEqual({ format: "esteira-spec/1", ...spec });
	});

	test("an empty wait and a wait in the item of a map", async () => {
		const fan: PipeSpec = {
			name: "fan",
			mode: "sync",
			stages: [
				{
					lines: {
						map: "$input",
						run: {
							pipe: {
								name: "line",
								stages: [
									{ price: { use: "price" } },
									{ ok: { wait: { data: "$input.sku" } } },
								],
							},
						},
					},
				},
				{ plain: { wait: {} } },
			],
		};
		const flow = fromJSON(fan, registry);
		const outcome = flow.start([{ sku: "a", qty: 1 }]);
		if (outcome instanceof Promise || outcome.status !== "suspended")
			throw new Error("expected a sync suspension");
		expect(outcome.waits.map((w) => [w.path, w.data])).toEqual([
			["lines/~0/ok", "a"],
		]);
		const next = flow.start([]);
		expect(next instanceof Promise ? undefined : next.status).toBe("suspended");
		expect(flow.toJSON()).toEqual({ format: "esteira-spec/1", ...fan });
	});

	test("validateSpec reports malformed waits", () => {
		const issues = (wait: unknown) =>
			validateSpec(
				{ name: "w", stages: [{ a: { wait } }] } as unknown as PipeSpec,
				registry,
			).map((i) => [i.code, i.pointer]);
		expect(issues(1)).toEqual([["invalid_shape", "/stages/0/a/wait"]]);
		expect(issues({ validate: "nope" })).toEqual([
			["unknown_function", "/stages/0/a/wait/validate"],
		]);
		expect(issues({ validate: 3 })).toEqual([
			["invalid_shape", "/stages/0/a/wait/validate"],
		]);
		expect(issues({ deadline: -5 })).toEqual([
			["invalid_shape", "/stages/0/a/wait/deadline"],
		]);
		expect(issues({ data: "$missing" })).toEqual([
			["unknown_path", "/stages/0/a/wait/data"],
		]);
		expect(issues({ when: 1 })).toEqual([
			["invalid_shape", "/stages/0/a/wait/when"],
		]);
		expect(
			validateSpec(
				{
					name: "w",
					stages: [{ a: { wait: {}, retry: { times: 1 } } }],
				} as unknown as PipeSpec,
				registry,
			).map((i) => i.code),
		).toEqual(["invalid_policy"]);
	});

	test("a wait with TypeScript functions is opaque in toJSON", () => {
		const flow = pipe<number>("ts")({
			w: { wait: { validate: (raw) => raw } },
		});
		expect(flow.toJSON().stages).toEqual([
			{ w: { opaque: "wait", path: "w", reason: "wait" } },
		]);
		const plain = pipe<number>("plain")({ w: { wait: { deadline: 5 } } });
		expect(plain.toJSON().stages).toEqual([{ w: { wait: { deadline: 5 } } }]);
	});
});
