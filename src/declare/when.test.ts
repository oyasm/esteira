import { describe, expect, test } from "bun:test";
import { pay } from "../checkout.fixtures";
import { versionOf } from "../domain/version";
import { type PipeEvent, pipe } from "../index";
import { compiledOf } from "./pipe";

// Builds pipes whose declarations are invalid on purpose: no static types here.
const loose = pipe as unknown as (
	name: string,
) => (...stages: unknown[]) => { describe(): unknown };

const order = { method: "card" as const, total: 10 };

describe("{ when, run, ...policy }", () => {
	test("runs run when the predicate holds and adds undefined when it does not", async () => {
		const p = pipe<number>("w")(
			{ big: { when: (s) => s.input > 10, run: (s) => s.input * 2 } },
			{ out: (s) => s.big ?? "skipped" },
		);
		expect(await p.run(20)).toBe(40);
		expect(await p.run(1)).toBe("skipped");
	});

	test("the policy on the same object applies to run", async () => {
		let calls = 0;
		const p = pipe<number>("w")({
			flaky: {
				when: () => true,
				run: () => {
					calls++;
					if (calls < 3) throw new Error("again");
					return calls;
				},
				retry: { times: 2 },
			},
		});
		expect(await p.run(0)).toBe(3);
		const sync = pipe.sync<number>("ws")({
			flaky: {
				when: (s) => s.input > 0,
				run: () => {
					calls++;
					if (calls < 5) throw new Error("again");
					return calls;
				},
				retry: { times: 1 },
			},
		});
		expect(sync.run(1)).toBe(5);
		expect(sync.run(0)).toBeUndefined();
	});

	test("run can be a mounted pipe", async () => {
		const p = pipe<typeof order>("w")({
			paid: {
				when: (s) => s.input.total > 0,
				run: { pipe: pay, from: (s) => s.input },
			},
		});
		expect(await p.run(order)).toEqual(await pay.run(order));
	});

	test("a node { when, run } is not a thenable: await does not call anything", async () => {
		let called = 0;
		const node = {
			when: () => {
				called++;
				return true;
			},
			run: () => {
				called++;
				return 1;
			},
		};
		expect("then" in node).toBe(false);
		expect(await node).toBe(node);
		expect(await Promise.resolve(node)).toBe(node);
		expect(called).toBe(0);
	});

	test("compiles to the same tree as { when, then }: path, describe, version and events agree", async () => {
		const predicate = (s: { input: number }) => s.input > 0;
		const target = (s: { input: number }) => s.input + 1;
		const withRun = pipe<number>("same")(
			{ a: { when: predicate, run: target, retry: { times: 1 }, timeout: 50 } },
			{ b: { when: predicate, run: { pipe: pay, from: () => order } } },
			{ c: { when: predicate, run: target } },
		);
		const withThen = pipe<number>("same")(
			{
				a: {
					when: predicate,
					then: { run: target, retry: { times: 1 }, timeout: 50 },
				},
			},
			{ b: { when: predicate, then: { pipe: pay, from: () => order } } },
			{ c: { when: predicate, then: target } },
		);
		expect(withRun.describe()).toEqual(withThen.describe());
		expect(versionOf(compiledOf(withRun))).toBe(
			versionOf(compiledOf(withThen)),
		);
		expect([...compiledOf(withRun).byPath.keys()]).toEqual([
			...compiledOf(withThen).byPath.keys(),
		]);
		const events = async (p: typeof withRun) => {
			const seen: string[] = [];
			const observer = (e: PipeEvent) => {
				if (e.type.startsWith("node:"))
					seen.push(`${e.type} ${"path" in e ? e.path : ""}`);
			};
			await p.run(1, { observers: [observer] });
			await p.run(0, { observers: [observer] });
			return seen;
		};
		expect(await events(withRun)).toEqual(await events(withThen as never));
	});

	test("rejects run with then, a when without run, and policy beside then", () => {
		const code = (node: unknown) => {
			try {
				loose("p")({ w: node });
			} catch (error) {
				return (error as { details?: { code?: string } }).details?.code;
			}
			return "ok";
		};
		expect(code({ when: () => true, run: () => 1, then: () => 1 })).toBe(
			"invalid-node",
		);
		expect(code({ when: () => true })).toBe("invalid-node");
		expect(code({ when: () => true, run: undefined })).toBe("invalid-node");
		expect(code({ when: () => true, then: () => 1, retry: { times: 1 } })).toBe(
			"invalid-option",
		);
		expect(code({ when: () => true, run: () => 1, foo: 1 })).toBe(
			"invalid-option",
		);
		expect(code({ when: () => true, run: 1 })).toBe("invalid-node");
		expect(code({ when: () => true, run: () => 1, strategy: () => "a" })).toBe(
			"invalid-node",
		);
		expect(code({ when: () => true, run: () => 1, retry: { times: 1 } })).toBe(
			"ok",
		);
	});
});
