import { describe, expect, test } from "bun:test";
import {
	EsteiraError,
	type EsteiraErrorCode,
	type FailureInfo,
	failureOf,
	markFailure,
} from "./errors";

describe("errors", () => {
	test('EsteiraError "timeout" carries path and timeout', () => {
		const error = new EsteiraError("timeout", {
			path: "pay/auth",
			timeout: 200,
		});
		expect(error).toBeInstanceOf(Error);
		expect(error).toBeInstanceOf(EsteiraError);
		expect(error.name).toBe("EsteiraError");
		expect(error.code).toBe("timeout");
		expect(error.details).toEqual({ path: "pay/auth", timeout: 200 });
		expect(error.message).toBe('Step "pay/auth" timed out after 200ms');
	});

	test('"unmatched-case" and "sync-violation" carry their details', () => {
		const unmatched = new EsteiraError("unmatched-case", {
			path: "payment",
			key: "boleto",
		});
		expect(unmatched.details).toEqual({ path: "payment", key: "boleto" });
		expect(unmatched.message).toBe(
			'Strategy "payment" has no case "boleto" and no otherwise',
		);
		const violation = new EsteiraError("sync-violation", {
			path: "a",
			reason: "promise",
		});
		expect(violation.details).toEqual({ path: "a", reason: "promise" });
		expect(violation.message).toBe(
			'Node "a" returned a promise in a sync pipe',
		);
		const timeout = new EsteiraError("sync-violation", {
			path: "b",
			reason: "timeout",
		});
		expect(timeout.message).toContain('"b"');
	});

	test("every code has a default message, and an explicit message wins", () => {
		expect(
			new EsteiraError("declaration", {
				code: "empty-pipe",
				pipe: "p",
				path: "",
			}).message,
		).toBe("esteira: invalid declaration (empty-pipe)");
		expect(
			new EsteiraError("snapshot-mismatch", { reason: "pipe" }).message,
		).toBe("esteira: snapshot cannot be resumed (pipe)");
		expect(
			new EsteiraError("invalid-spec", { issues: [], pipe: "x" }).message,
		).toBe('Invalid pipe spec "x": no issue');
		expect(
			new EsteiraError("timeout", { path: "a", timeout: 1 }, "custom").message,
		).toBe("custom");
	});

	test("details are frozen copies", () => {
		const details = { path: "a", timeout: 1 };
		const error = new EsteiraError("timeout", details);
		expect(error.details).not.toBe(details);
		expect(Object.isFrozen(error.details)).toBe(true);
	});

	test("instanceof and code narrow details, with no helper", () => {
		const caught: unknown = new EsteiraError("unmatched-case", {
			path: "s",
			key: "k",
		});
		if (caught instanceof EsteiraError && caught.code === "unmatched-case") {
			const key: string = caught.details.key;
			expect(key).toBe("k");
			// @ts-expect-error: timeout belongs to the details of "timeout"
			expect(caught.details.timeout).toBeUndefined();
		} else throw new Error("not narrowed");
		const other: unknown = caught;
		if (other instanceof EsteiraError) {
			const code: EsteiraErrorCode = other.code;
			expect(code).toBe("unmatched-case");
			// @ts-expect-error: details is a union until code is checked
			expect(other.details.key).toBe("k");
		}
		// @ts-expect-error: details must match the code
		expect(new EsteiraError("timeout", { path: "a", key: "k" })).toBeDefined();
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
