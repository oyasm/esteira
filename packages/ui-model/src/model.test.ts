import { describe, expect, test } from "bun:test";
import type { PipeSpec } from "@esteira/core/spec";
import { manifest, spec } from "./fixtures";
import { blocksOf } from "./layout";
import { validateSpecWith } from "./manifest";
import { scopeAt } from "./scope";
import { selectBlock } from "./select";

const paths = (pointer: string) =>
	scopeAt(spec, pointer, manifest).map((entry) => entry.path);

describe("validateSpecWith", () => {
	test("accepts a spec whose names are in the manifest", () => {
		expect(validateSpecWith(spec, manifest)).toEqual([]);
	});

	test("reports what the registry lacks, with the rules of the core", () => {
		const bad: PipeSpec = {
			name: "p",
			stages: [
				{ a: { use: "nope", codec: "x", retry: { times: 1, when: "y" } } },
				{ b: { pipe: "ghost" } },
			],
		};
		const codes = validateSpecWith(bad, manifest).map((issue) => issue.code);
		expect(codes).toEqual([
			"unknown_function",
			"unknown_retry_when",
			"unknown_codec",
			"unknown_pipe",
		]);
	});

	test("a paths issue comes from the core too", () => {
		const bad: PipeSpec = {
			name: "p",
			stages: [
				{ a: { use: "findUser", from: "$later" } },
				{ later: { use: "findUser" } },
			],
		};
		expect(validateSpecWith(bad, manifest).map((issue) => issue.code)).toEqual([
			"unknown_path",
		]);
	});

	test("a sync pipe of the manifest mounts in a sync pipe, an async one does not", () => {
		const sync = {
			name: "p",
			mode: "sync" as const,
			stages: [{ a: { pipe: "calc" } }],
		};
		expect(
			validateSpecWith(sync, {
				functions: {},
				pipes: { calc: { mode: "sync" } },
			}),
		).toEqual([]);
		expect(
			validateSpecWith(sync, { functions: {}, pipes: { calc: {} } }).map(
				(i) => i.code,
			),
		).toEqual(["mode_mismatch"]);
	});
});

describe("scopeAt with needs", () => {
	const ci = {
		name: "ci",
		stages: [
			{
				parallel: {
					build: { use: "findUser" },
					lint: { use: "payPix" },
					test: { use: "charge", from: "$build" },
					ship: { use: "charge", from: "$test" },
				},
				needs: { test: ["build"], ship: ["test"] },
			},
		],
	} as unknown as PipeSpec;

	test("a branch sees its ancestors (transitively) and not the other siblings", () => {
		const at = (branch: string) =>
			scopeAt(ci, `/stages/0/parallel/${branch}`, manifest)
				.map((entry) => entry.path)
				.filter((path) => !path.includes("."));
		expect(at("build")).toEqual(["$input", "$parent"]);
		expect(at("test")).toEqual(["$input", "$parent", "$build"]);
		expect(at("ship")).toEqual(["$input", "$parent", "$test", "$build"]);
		expect(
			scopeAt(ci, "/stages/0/parallel/test", manifest).find(
				(entry) => entry.path === "$build",
			)?.schema,
		).toBeDefined();
	});
});

describe("scopeAt", () => {
	test("a step sees the input, the parent and the steps before it", () => {
		expect(paths("/stages/2/review")).toContain("$profile");
		expect(paths("/stages/2/review")).toContain("$user");
		expect(paths("/stages/2/review")).not.toContain("$review");
		expect(paths("/stages/0/user").filter((p) => !p.includes("."))).toEqual([
			"$input",
			"$parent",
		]);
	});

	test("the branches of a parallel stage do not see each other", () => {
		const orders = paths("/stages/1/parallel/orders");
		expect(orders).toContain("$user");
		expect(orders).not.toContain("$profile");
		expect(paths("/stages/2/review")).toContain("$orders");
	});

	test("the schema of a function becomes the type of its step and of its fields", () => {
		const entries = scopeAt(spec, "/stages/2/review", manifest);
		expect(entries.find((e) => e.path === "$user.id")?.schema).toEqual({
			type: "string",
		});
		expect(entries.find((e) => e.path === "$user")?.origin).toBe("step");
		expect(entries.find((e) => e.path === "$profile")?.schema).toBeUndefined();
	});

	test("the run of a map reads the item as $input and the state as $parent", () => {
		const inside = scopeAt(spec, "/stages/4/charges/run", manifest);
		expect(inside.find((e) => e.path === "$input")?.origin).toBe("item");
		expect(inside.map((e) => e.path)).toContain("$parent.user");
		expect(inside.map((e) => e.path)).toContain("$parent.input");
		expect(inside.map((e) => e.path)).not.toContain("$user");
	});

	test("a later step sees a map as a list of what its run gives", () => {
		const result = scopeAt(spec, "/stages/5/result", manifest);
		expect(result.find((e) => e.path === "$charges")?.schema).toEqual({
			type: "array",
			items: { type: "number" },
		});
	});

	test("an inline pipe has its own input and its steps", () => {
		const inline: PipeSpec = {
			name: "p",
			stages: [
				{ a: { use: "findUser" } },
				{
					b: {
						pipe: {
							name: "in",
							stages: [{ x: { use: "charge" } }, { y: { use: "charge" } }],
						},
					},
				},
			],
		};
		const names = scopeAt(inline, "/stages/1/b/pipe/stages/1/y", manifest).map(
			(e) => e.path,
		);
		expect(names).toContain("$x");
		expect(names).toContain("$parent.a");
		expect(names).not.toContain("$a");
	});

	test("a pointer that is not one gives the scope of the pipe", () => {
		expect(paths("nope")).toEqual(["$input", "$parent"]);
	});
});

describe("selectBlock", () => {
	test("reaches stages and nodes by pointer", () => {
		expect(selectBlock(spec, "")?.kind).toBe("root");
		expect(selectBlock(spec, "/stages/1")?.kind).toBe("parallel");
		expect(selectBlock(spec, "/stages/0")?.kind).toBe("stage");
		expect(selectBlock(spec, "/stages/0/user")?.kind).toBe("use");
		expect(selectBlock(spec, "/stages/1/parallel/profile")?.kind).toBe("pipe");
		expect(selectBlock(spec, "/stages/3/payment/cases/card")?.kind).toBe(
			"pipe",
		);
		expect(selectBlock(spec, "/stages/3/payment/otherwise")?.value).toEqual({
			use: "payManual",
		});
		expect(selectBlock(spec, "/stages/4/charges/run")?.kind).toBe("use");
	});

	test("what is not a block gives undefined", () => {
		expect(selectBlock(spec, "/stages/9")).toBeUndefined();
		expect(selectBlock(spec, "/stages/0/user/from")).toBeUndefined();
		expect(selectBlock(spec, "/stages/3/payment/cases")).toBeUndefined();
		expect(selectBlock(spec, "stages")).toBeUndefined();
	});
});

describe("blocksOf", () => {
	test("is one flat column, with lanes for branches and cases", () => {
		const blocks = blocksOf(spec).map((b) => [
			b.pointer,
			b.kind,
			b.depth,
			b.label,
			b.lane,
		]);
		expect(blocks).toEqual([
			["/stages/0/user", "use", 0, "user", undefined],
			["/stages/1", "parallel", 0, "parallel", undefined],
			["/stages/1/parallel/profile", "pipe", 1, "profile", "profile"],
			["/stages/1/parallel/orders", "use", 1, "orders", "orders"],
			["/stages/2/review", "when", 0, "review", undefined],
			["/stages/2/review/run", "use", 1, "use awaitReview", undefined],
			["/stages/3/payment", "strategy", 0, "payment", undefined],
			["/stages/3/payment/cases/pix", "use", 1, "use payPix", "pix"],
			["/stages/3/payment/cases/card", "pipe", 1, "pipe pay", "card"],
			["/stages/3/payment/otherwise", "use", 1, "use payManual", "otherwise"],
			["/stages/4/charges", "map", 0, "charges", undefined],
			["/stages/4/charges/run", "use", 1, "use charge", undefined],
			["/stages/5/result", "value", 0, "result", undefined],
		]);
	});

	test("every pointer of the column selects a block of the same kind", () => {
		for (const block of blocksOf(spec))
			expect(selectBlock(spec, block.pointer)?.kind).toBe(block.kind);
	});

	test("an inline pipe puts its stages one level deeper", () => {
		const inline: PipeSpec = {
			name: "p",
			stages: [
				{ b: { pipe: { name: "in", stages: [{ x: { use: "charge" } }] } } },
			],
		};
		expect(blocksOf(inline).map((b) => [b.pointer, b.depth])).toEqual([
			["/stages/0/b", 0],
			["/stages/0/b/pipe/stages/0/x", 1],
		]);
	});
});
