import { describe, expect, test } from "bun:test";
import { EsteiraError, failureOf, pipe } from "../index";
import type { StandardSchema } from "../types";

/** A Standard Schema for tests: check refuses with a message, or gives the (maybe transformed) value. */
function schema<I, O>(
	check: (value: unknown) => O | string,
	options: { async?: boolean } = {},
): StandardSchema<I, O> {
	return {
		"~standard": {
			version: 1,
			vendor: "test",
			validate(value) {
				const out = check(value);
				const result =
					typeof out === "string" && out.startsWith("!")
						? { issues: [{ message: out.slice(1), path: ["id"] }] }
						: { value: out as O };
				return options.async ? Promise.resolve(result) : result;
			},
		},
	};
}

const idSchema = schema<unknown, { id: number }>((v) =>
	typeof (v as { id?: unknown })?.id === "number"
		? { id: (v as { id: number }).id }
		: "!id must be a number",
);

describe("pipe(name, { input, output })", () => {
	test("the input goes through its schema, and the schema types the entry", async () => {
		const p = pipe("in", { input: idSchema })({
			double: (s) => s.input.id * 2,
		});
		expect(await p.run({ id: 2, extra: true } as never)).toBe(4);
	});

	test("a refused input fails with invalid-value before any event", async () => {
		const events: string[] = [];
		const p = pipe("in", { input: idSchema })({
			double: (s) => s.input.id * 2,
		});
		const error = await p
			.run({ id: "x" } as never, { observers: [(e) => events.push(e.type)] })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EsteiraError);
		expect((error as EsteiraError).code).toBe("invalid-value");
		expect((error as EsteiraError<"invalid-value">).details).toEqual({
			at: "input",
			path: "in",
			issues: [{ message: "id must be a number", path: ["id"] }],
		});
		expect((error as Error).message).toBe(
			'esteira: the input of "in" does not match its schema: id must be a number at id',
		);
		expect(failureOf(error)?.phase).toBe("input");
		expect(events).toEqual([]);
	});

	test("what the schema gives back replaces the input", async () => {
		const trim = schema<unknown, string>((v) => String(v).trim());
		const p = pipe("trim", { input: trim })({ len: (s) => s.input.length });
		expect(await p.run("  ab  ")).toBe(2);
	});

	test("an async schema works in an async pipe", async () => {
		const later = schema<unknown, number>((v) => Number(v) + 1, {
			async: true,
		});
		const p = pipe("later", { input: later })({ out: (s) => s.input });
		expect(await p.run(1)).toBe(2);
	});

	test("a sync pipe refuses an async schema with sync-violation", () => {
		const later = schema<unknown, number>((v) => Number(v), { async: true });
		const p = pipe.sync("later", { input: later })({ out: (s) => s.input });
		let error: unknown;
		try {
			p.run(1);
		} catch (e) {
			error = e;
		}
		expect((error as EsteiraError).code).toBe("sync-violation");
		expect(failureOf(error)?.phase).toBe("input");
	});

	test("the output goes through its schema, after the last stage", async () => {
		const positive = schema<unknown, number>((v) =>
			typeof v === "number" && v > 0 ? v : "!must be positive",
		);
		const p = pipe<number>("out", { output: positive })({
			minus: (s) => s.input - 1,
		});
		expect(await p.run(2)).toBe(1);
		const error = await p.run(1).catch((e: unknown) => e);
		expect((error as EsteiraError).code).toBe("invalid-value");
		expect((error as EsteiraError<"invalid-value">).details.at).toBe("output");
		expect(failureOf(error)?.phase).toBe("output");
	});

	test("a refused output ends the run with run:end error and compensates", async () => {
		const undone: string[] = [];
		const never = schema<unknown, number>(() => "!no");
		const events: string[] = [];
		const p = pipe<number>("out", { output: never })({
			charge: { run: (s) => s.input, undo: () => void undone.push("charge") },
		});
		const error = await p
			.run(1, {
				observers: [
					(e) =>
						events.push(e.type === "run:end" ? `run:end ${e.status}` : e.type),
				],
			})
			.catch((e: unknown) => e);
		expect((error as EsteiraError).code).toBe("invalid-value");
		expect(undone).toEqual(["charge"]);
		expect(events.at(-1)).toBe("run:end error");
	});

	test("start validates the input, and runFrom the input of its state", async () => {
		const p = pipe("in", { input: idSchema })(
			{ a: (s) => s.input.id },
			{ b: (s) => s.a + 1 },
		);
		const started = await p.start({ id: "x" } as never);
		expect(
			started.status === "error" && (started.error as EsteiraError).code,
		).toBe("invalid-value");
		const from = await p
			.runFrom("b", { input: { id: "x" }, a: 1 } as never)
			.catch((e: unknown) => e);
		expect((from as EsteiraError).code).toBe("invalid-value");
		expect(
			await p.runFrom("b", { input: { id: 1, more: 1 }, a: 1 } as never),
		).toBe(2);
	});

	test("a pipe option that is not a schema is refused", () => {
		expect(() => pipe("bad", { input: {} as never })).toThrow(
			"input must be a Standard Schema",
		);
	});

	test(".pipe(...) keeps both schemas: it continues the same pipe", async () => {
		const small = schema<unknown, number>((v) =>
			typeof v === "number" && v < 10 ? v : "!too big",
		);
		const p = pipe("in", { input: idSchema, output: small })({
			a: (s) => s.input.id,
		}).pipe({ b: (s) => s.a + 1 });
		expect(await p.run({ id: 1 })).toBe(2);
		const input = await p.run({ id: "x" } as never).catch((e: unknown) => e);
		expect((input as EsteiraError).code).toBe("invalid-value");
		const output = await p.run({ id: 9 }).catch((e: unknown) => e);
		expect((output as EsteiraError<"invalid-value">).details.at).toBe("output");
	});
});

describe("wait.validate as a schema", () => {
	test("the payload goes through the schema; a refused one is invalid-value at signal", async () => {
		const p = pipe("approve")(
			{ ok: { wait: { validate: idSchema } } },
			{ id: (s) => s.ok.id },
		);
		const started = await p.start(undefined);
		if (started.status !== "suspended")
			throw new Error("expected a suspension");
		const refused = await p
			.resume(started.snapshot, { signals: { ok: { id: "x" } } })
			.catch((e: unknown) => e);
		expect((refused as EsteiraError).code).toBe("invalid-value");
		expect((refused as EsteiraError<"invalid-value">).details).toMatchObject({
			at: "signal",
			path: "ok",
		});
		expect(failureOf(refused)?.phase).toBe("signal");
		expect(
			await p.resume(started.snapshot, { signals: { ok: { id: 7 } } }),
		).toBe(7);
	});
});
