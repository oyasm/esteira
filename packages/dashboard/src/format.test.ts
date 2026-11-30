import { describe, expect, test } from "bun:test";
import { pipe } from "@esteira/core";
import { createRunView, renderTree } from "@esteira/core/observe";
import { duration, SYMBOLS } from "./format";

// The symbols are kept here (the core does not export them); this checks they stay those renderTree prints.
describe("SYMBOLS", () => {
	const description = pipe<number>("p")({ a: (s) => s.input }).describe();
	const base = createRunView(description, "r");
	const statuses: (keyof typeof SYMBOLS)[] = [
		"pending",
		"running",
		"ok",
		"error",
		"aborted",
		"timeout",
		"skipped",
		"restored",
		"suspended",
		"undone",
	];
	test("covers every status", () => {
		expect(Object.keys(SYMBOLS).sort()).toEqual([...statuses].sort());
	});
	for (const status of statuses) {
		const symbol = SYMBOLS[status];
		test(`${status} is drawn ${symbol} by renderTree`, () => {
			const children = base.root.children.map((child) => ({
				...child,
				status,
			}));
			const view = { ...base, root: { ...base.root, children } };
			const line = renderTree(description, view).split("\n")[1];
			expect(line).toContain(` ${symbol} ${status}`);
		});
	}
});

describe("duration", () => {
	test("agrees with renderTree", () => {
		const description = pipe<number>("p")({ a: (s) => s.input }).describe();
		const base = createRunView(description, "r");
		for (const ms of [250, 1500]) {
			const children = base.root.children.map((child) => ({
				...child,
				status: "ok" as const,
				duration: ms,
			}));
			const view = { ...base, root: { ...base.root, children } };
			expect(renderTree(description, view)).toContain(`ok ${duration(ms)}`);
		}
	});
});
