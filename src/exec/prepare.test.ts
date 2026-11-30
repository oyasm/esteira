import { describe, expect, test } from "bun:test";
import { pay } from "../checkout.fixtures";
import { compiledOf } from "../declare/pipe";
import type { Sink } from "./hooks";
import { makePrepare } from "./prepare";

const none = () => undefined;

describe("makePrepare", () => {
	test("builds nothing when the factories decide there is nothing to build", () => {
		const prepare = makePrepare(none, none);
		expect(prepare(compiledOf(pay), {})).toEqual({});
		expect(prepare(compiledOf(pay), undefined)).toEqual({});
	});

	test("calls createSink with observers, capture and the compiled pipe", () => {
		const sink: Sink = { emit: () => {} };
		const calls: unknown[][] = [];
		const prepare = makePrepare((...args) => {
			calls.push(args);
			return args[0]?.length ? sink : undefined;
		}, none);
		const c = compiledOf(pay);
		const observers = [() => {}];
		expect(prepare(c, { observers, capture: true }).sink).toBe(sink);
		expect(calls[0]).toEqual([observers, true, c]);
		expect("sink" in prepare(c, {})).toBe(false);
	});

	test("builds a checkpoint from createCheckpoint, which decides when there is none", () => {
		const checkpoint = () => ({ at: null });
		const prepare = makePrepare(none, (_c, options) =>
			options?.onSnapshot ? checkpoint : undefined,
		);
		const c = compiledOf(pay);
		expect(prepare(c, { onSnapshot: () => {} }).checkpoint).toBe(checkpoint);
		expect("checkpoint" in prepare(c, {})).toBe(false);
	});

	test("merges extra fields", () => {
		const startAt = { path: "a", state: { input: 1 } };
		expect(
			makePrepare(none, none)(compiledOf(pay), {}, { startAt, resumed: true }),
		).toEqual({ startAt, resumed: true });
	});
});
