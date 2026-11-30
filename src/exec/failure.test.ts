import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { compiledOf } from "../declare/pipe";
import { EsteiraError } from "../domain/errors";
import { statusOf } from "./failure";

const plain = pipe<number>("plain")({ a: (s) => s.input + 1 });

describe("failure", () => {
	test("statusOf tells timeout, aborted and error apart", () => {
		const node = compiledOf(plain).root.stages[0];
		if (node === undefined) throw new Error("no stage");
		const live = new AbortController().signal;
		const timeout = (path: string) =>
			new EsteiraError("timeout", { path, timeout: 1 });
		expect(statusOf(timeout("a"), node, live)).toBe("timeout");
		expect(statusOf(timeout("b"), node, live)).toBe("error");
		const other = new EsteiraError("unmatched-case", { path: "a", key: "k" });
		expect(statusOf(other, node, live)).toBe("error");
		expect(statusOf(new Error("x"), node, AbortSignal.abort())).toBe("aborted");
		expect(statusOf(new Error("x"), node, live)).toBe("error");
	});
});
