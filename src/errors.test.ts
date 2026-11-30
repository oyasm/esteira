import { describe, expect, test } from "bun:test";
import {
	type FailureInfo,
	failureOf,
	markFailure,
	StepTimeout,
	SyncViolation,
	UnmatchedCase,
} from "./errors";

describe("errors", () => {
	test("StepTimeout carries path and timeout", () => {
		const error = new StepTimeout("pay/auth", 200);
		expect(error).toBeInstanceOf(Error);
		expect(error).toBeInstanceOf(StepTimeout);
		expect(error.name).toBe("StepTimeout");
		expect(error.path).toBe("pay/auth");
		expect(error.timeout).toBe(200);
		expect(error.message).toBe('Step "pay/auth" timed out after 200ms');
	});

	test("UnmatchedCase and SyncViolation carry their fields", () => {
		const unmatched = new UnmatchedCase("payment", "boleto");
		expect(unmatched).toBeInstanceOf(Error);
		expect(unmatched.name).toBe("UnmatchedCase");
		expect(unmatched.path).toBe("payment");
		expect(unmatched.key).toBe("boleto");
		expect(unmatched.message).toBe(
			'Strategy "payment" has no case "boleto" and no otherwise',
		);
		const violation = new SyncViolation("a", "promise");
		expect(violation).toBeInstanceOf(TypeError);
		expect(violation.name).toBe("SyncViolation");
		expect(violation.path).toBe("a");
		expect(violation.reason).toBe("promise");
		expect(new SyncViolation("b", "timeout").message).toContain('"b"');
		expect(new SyncViolation("c", "async-node").reason).toBe("async-node");
	});

	test("markFailure and failureOf keep the information aside", () => {
		const error = new Error("x");
		const keys = Object.keys(error);
		const info: FailureInfo = {
			pipe: "p",
			path: "a",
			attempt: 1,
			phase: "step",
		};
		markFailure(error, info);
		expect(failureOf(error)).toEqual(info);
		expect(Object.keys(error)).toEqual(keys);
	});

	test("the last mark wins", () => {
		const error = new Error("x");
		markFailure(error, { pipe: "p", path: "a", attempt: 1, phase: "step" });
		markFailure(error, { pipe: "q", path: "b", attempt: 2, phase: "abort" });
		expect(failureOf(error)).toEqual({
			pipe: "q",
			path: "b",
			attempt: 2,
			phase: "abort",
		});
	});

	test("primitives have no failure information", () => {
		for (const value of ["x", null, undefined, 42])
			expect(failureOf(value)).toBeUndefined();
		expect(() =>
			markFailure("x", { pipe: "p", path: "a", attempt: 1, phase: "step" }),
		).not.toThrow();
		expect(failureOf(new Error("never marked"))).toBeUndefined();
	});

	test("FailureInfo is typed", () => {
		const info: FailureInfo | undefined = failureOf(new Error("x"));
		// @ts-expect-error: not a phase
		const other = info?.phase === "other";
		expect(other).toBe(false);
	});
});
