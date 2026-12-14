import { describe, expect, test } from "bun:test";
import { parseExpr, type SpecIssue } from "@esteira/core/spec";
import { freeStepName, setAt } from "@esteira/ui-model";
import { newStage } from "./blocks";
import { convert, readLiteral } from "./expr-model";
import { exprToText, readExprText } from "./expr-text";
import { manifest, spec } from "./fixtures";
import { placeIssues } from "./issues";
import {
	fromExprTemplate,
	hasTemplateKeys,
	readTemplate,
	templateText,
	toExprTemplate,
} from "./template-text";

describe("expression text", () => {
	test("prints what parseExpr reads back as the same expression", () => {
		for (const text of [
			"$a > 1 && ($b || !$c)",
			"$a == 'x' || $b in $c && $d != null",
			"!($a <= -2)",
			'$s == "$literal-ish"',
			"$a ?? $b ?? 1",
			"($a ?? $b) && $c",
			"$a ?? ($b || $c)",
			"($a ?? $b) == 'x'",
		]) {
			const expr = parseExpr(text);
			expect(parseExpr(exprToText(expr) ?? "")).toEqual(expr);
		}
	});

	test("has no text for what the syntax cannot say", () => {
		expect(exprToText({ exists: "$a" })).toBeUndefined();
		expect(exprToText({ in: ["$a", { $literal: [1, 2] }] })).toBeUndefined();
	});

	test("a syntax error keeps its position", () => {
		const read = readExprText("$a > && $b");
		expect(read).toMatchObject({ ok: false, position: 5 });
	});
});

describe("builder model", () => {
	test("switching operators keeps the operands that fit", () => {
		expect(convert({ gt: ["$a", 1] }, "eq", "$input")).toEqual({
			eq: ["$a", 1],
		});
		expect(convert("$a", "exists", "$input")).toEqual({ exists: "$a" });
		expect(convert({ gt: ["$a", 1] }, "and", "$input")).toEqual({
			and: [{ gt: ["$a", 1] }, true],
		});
	});

	test("coalesce is a list: built from a value, switched with and/or keeping the operands", () => {
		expect(convert("$a", "coalesce", "$input")).toEqual({
			coalesce: ["$a", null],
		});
		expect(convert({ and: ["$a", "$b"] }, "coalesce", "$input")).toEqual({
			coalesce: ["$a", "$b"],
		});
		expect(convert({ coalesce: ["$a", "$b"] }, "or", "$input")).toEqual({
			or: ["$a", "$b"],
		});
		expect(convert({ coalesce: ["$a", "$b"] }, "path", "$input")).toBe("$a");
	});

	test("a literal that would read as a path or an operator is wrapped", () => {
		expect(readLiteral("12")).toBe(12);
		expect(readLiteral("pix")).toBe("pix");
		expect(readLiteral("$x")).toEqual({ $literal: "$x" });
		expect(readLiteral("[1]")).toEqual({ $literal: [1] });
	});
});

describe("templates, names and pointers", () => {
	test("a template reads as a path or JSON", () => {
		expect(readTemplate("$user.id")).toEqual({ ok: true, value: "$user.id" });
		expect(readTemplate('{"a": "$b"}')).toEqual({
			ok: true,
			value: { a: "$b" },
		});
		expect(readTemplate("")).toEqual({ ok: true, value: undefined });
		expect(readTemplate("{").ok).toBe(false);
		expect(templateText({ a: 1 })).toBe('{"a":1}');
	});

	test("new names are free in the pipe", () => {
		expect(freeStepName(spec, "user")).toBe("user2");
		expect(
			Object.keys(newStage(spec, "parallel", manifest).parallel ?? {}),
		).toEqual(["branch", "branch2"]);
	});

	test("setAt copies the path and removes a key with undefined", () => {
		const next = setAt(spec, "/stages/0/user/from", undefined);
		expect(next.stages[0]).toEqual({
			user: { use: "findUser", undo: { use: "refund" } },
		});
		expect(next.stages[1]).toBe(spec.stages[1]);
		expect(spec.stages[0]).toHaveProperty("user.from");
	});

	test("issues go to the deepest block, a stage issue to its first block", () => {
		const issue = (pointer: string): SpecIssue => ({
			code: "invalid_shape",
			pointer,
			message: pointer,
		});
		const placed = placeIssues(
			[issue("/stages/0/a/from"), issue("/stages/1"), issue("/name")],
			["/stages/0/a", "/stages/1/b", "/stages/1/b/run"],
		);
		expect([...placed.keys()]).toEqual(["/stages/0/a", "/stages/1/b", ""]);
	});
});

describe("templates and expressions", () => {
	test("a value becomes the { $expr } that gives the same value", () => {
		expect(toExprTemplate("$a.b")).toEqual({ $expr: "$a.b" });
		expect(toExprTemplate(3)).toEqual({ $expr: 3 });
		expect(toExprTemplate("plain")).toEqual({ $expr: "plain" });
		expect(toExprTemplate([1, "$a"])).toEqual({
			$expr: { $literal: [1, "$a"] },
		});
		expect(toExprTemplate({ $literal: "$5" })).toEqual({
			$expr: { $literal: "$5" },
		});
		expect(toExprTemplate(undefined)).toEqual({ $expr: null });
	});

	test("a { $expr } goes back keeping what fits", () => {
		expect(fromExprTemplate({ $expr: "$a" })).toBe("$a");
		expect(fromExprTemplate({ $expr: { $literal: [1] } })).toEqual({
			$literal: [1],
		});
		expect(
			fromExprTemplate({
				$expr: { coalesce: [{ $literal: "$x" }, "$b", "$c"] },
			}),
		).toBe("$b");
		expect(fromExprTemplate({ $expr: { coalesce: [] } })).toBeNull();
	});

	test("only a plain object template lists its keys", () => {
		expect(hasTemplateKeys({ a: 1 })).toBe(true);
		expect(hasTemplateKeys({ $literal: { a: 1 } })).toBe(false);
		expect(hasTemplateKeys({ $expr: "$a" })).toBe(false);
		expect(hasTemplateKeys(["$a"])).toBe(false);
	});
});
