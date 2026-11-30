import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { pay } from "./checkout.fixtures";
import { compiledOf } from "./declare/pipe";
import {
	install,
	need,
	prepare,
	type Runtime,
	runtime,
	type Sink,
} from "./runtime";

let saved: Runtime;
beforeEach(() => {
	saved = { ...runtime };
	for (const key of Object.keys(runtime) as (keyof Runtime)[])
		delete runtime[key];
});
afterEach(() => {
	for (const key of Object.keys(runtime) as (keyof Runtime)[])
		delete runtime[key];
	Object.assign(runtime, saved);
});

describe("runtime", () => {
	test("install merges implementations and later installs override", () => {
		const a = async () => 1;
		const b = async () => 2;
		const s = () => 3;
		install({ execute: a });
		install({ executeSync: s });
		expect(runtime.execute).toBe(a);
		install({ execute: b });
		expect(runtime.execute).toBe(b);
		expect(runtime.executeSync).toBe(s);
	});

	test("need returns the implementation or throws naming the feature and the key", () => {
		expect(() => need("resume", "resume()")).toThrow(
			'esteira: resume() is not available: import from "esteira" so that every module installs itself (missing runtime.resume)',
		);
		const resume = () => 1;
		install({ resume });
		expect(need("resume", "resume()")).toBe(resume);
	});

	test("prepare builds nothing when no hook is installed and none is asked for", () => {
		expect(prepare(compiledOf(pay), {})).toEqual({});
		expect(prepare(compiledOf(pay), undefined)).toEqual({});
	});

	test("prepare calls createSink with observers, capture and the compiled pipe", () => {
		const sink: Sink = { emit: () => {} };
		const calls: unknown[][] = [];
		install({
			createSink: (...args) => {
				calls.push(args);
				return args[0]?.length ? sink : undefined;
			},
		});
		const c = compiledOf(pay);
		const observers = [() => {}];
		expect(prepare(c, { observers, capture: true }).sink).toBe(sink);
		expect(calls[0]).toEqual([observers, true, c]);
		expect("sink" in prepare(c, {})).toBe(false);
	});

	test("prepare builds a checkpoint from createCheckpoint, which decides when there is none", () => {
		const checkpoint = () => ({ at: null });
		install({
			createCheckpoint: (_c, options) =>
				options?.onSnapshot ? checkpoint : undefined,
		});
		const c = compiledOf(pay);
		expect(prepare(c, { onSnapshot: () => {} }).checkpoint).toBe(checkpoint);
		expect("checkpoint" in prepare(c, {})).toBe(false);
	});

	test("prepare throws when observers or onSnapshot come without their implementation", () => {
		const c = compiledOf(pay);
		expect(() => prepare(c, { observers: [() => {}] })).toThrow(
			"missing runtime.createSink",
		);
		expect(() => prepare(c, { onSnapshot: () => {} })).toThrow(
			"missing runtime.createCheckpoint",
		);
		expect(prepare(c, { observers: [] })).toEqual({});
	});

	test("prepare merges extra fields", () => {
		const startAt = { path: "a", state: { input: 1 } };
		expect(prepare(compiledOf(pay), {}, { startAt, resumed: true })).toEqual({
			startAt,
			resumed: true,
		});
	});
});
