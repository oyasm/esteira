import { describe, expect, test } from "bun:test";
import { pipe } from "@esteira/core";
import type { PipeSpec } from "@esteira/core/spec";
import { removeBranch, setNeeds } from "./block-ops";
import { manifest, spec } from "./fixtures";
import { validateSpecWith } from "./manifest";
import {
	convertToMap,
	setPolicy,
	unwrapParallel,
	wrapInParallel,
} from "./shape-ops";
import { insertStage, moveStage, removeStage, renameStep } from "./stage-ops";

function freeze<T>(value: T): T {
	if (typeof value === "object" && value !== null) {
		for (const inner of Object.values(value)) freeze(inner);
		Object.freeze(value);
	}
	return value;
}

const base = freeze(structuredClone(spec));
const names = (s: PipeSpec) =>
	s.stages.map((stage) => Object.keys(stage).join(","));

describe("stage operations", () => {
	test("insertStage puts a stage where asked and leaves the original alone", () => {
		const { spec: next, issues } = insertStage(base, 1, {
			audit: { use: "payPix" },
		});
		expect(issues).toEqual([]);
		expect(names(next)[1]).toBe("audit");
		expect(next.stages).toHaveLength(base.stages.length + 1);
		expect(validateSpecWith(next, manifest)).toEqual([]);
	});

	test("insertStage refuses a taken, reserved or malformed name, and a bad index or shape", () => {
		const codes = (stage: unknown, at = 0) =>
			insertStage(base, at, stage as never).issues.map((i) => i.code);
		expect(codes({ user: { use: "payPix" } })).toEqual(["duplicate_key"]);
		expect(codes({ input: { use: "payPix" } })).toEqual(["reserved_name"]);
		expect(codes({ "a b": { use: "payPix" } })).toEqual(["invalid_name"]);
		expect(codes({ a: { use: "x" }, b: { use: "y" } })).toEqual([
			"invalid_shape",
		]);
		expect(codes("nope")).toEqual(["invalid_shape"]);
		expect(codes({ a: { use: "x" } }, 99)).toEqual(["invalid_shape"]);
		expect(insertStage(base, 99, { a: { use: "x" } }).spec).toBe(base);
	});

	test("insertStage takes a parallel group and checks every branch name", () => {
		const group = { parallel: { a: { use: "payPix" }, b: { use: "payPix" } } };
		expect(insertStage(base, 0, group).issues).toEqual([]);
		const twice = { parallel: { user: { use: "payPix" } } };
		expect(insertStage(base, 0, twice).issues.map((i) => i.code)).toEqual([
			"duplicate_key",
		]);
	});

	test("moveStage reorders; the final index is counted after taking the stage out", () => {
		const { spec: next } = moveStage(base, 0, 2);
		expect(names(next).slice(0, 3)).toEqual([
			"parallel,concurrency",
			"review",
			"user",
		]);
		expect(moveStage(base, 2, 2).spec).toBe(base);
		expect(moveStage(base, 0, 99).issues.map((i) => i.code)).toEqual([
			"invalid_shape",
		]);
		expect(moveStage(base, -1, 0).spec).toBe(base);
	});

	test("removeStage drops a stage but never the last one", () => {
		expect(removeStage(base, 0).spec.stages).toHaveLength(
			base.stages.length - 1,
		);
		expect(removeStage(base, 40).issues).toHaveLength(1);
		const one: PipeSpec = { name: "p", stages: [{ a: { use: "payPix" } }] };
		expect(removeStage(one, 0)).toEqual({
			spec: one,
			issues: expect.any(Array),
		});
		expect(removeStage(one, 0).issues[0]?.pointer).toBe("/stages");
	});
});

describe("renameStep", () => {
	test("rewrites the paths inside a { $expr } of a template, not inside a $literal", () => {
		const local = {
			name: "exprs",
			stages: [
				{ user: { value: { id: 1 } } },
				{
					tag: {
						value: {
							id: {
								$expr: {
									coalesce: [
										"$input.id",
										"$user.id",
										{ $literal: "$user.id" },
									],
								},
							},
							seen: { $expr: { exists: "$user.id" } },
							raw: { $literal: { $expr: "$user.id" } },
						},
					},
				},
			],
		} as PipeSpec;
		const { spec: next, issues } = renameStep(local, "user", "customer");
		expect(issues).toEqual([]);
		expect(next.stages[1]).toEqual({
			tag: {
				value: {
					id: {
						$expr: {
							coalesce: [
								"$input.id",
								"$customer.id",
								{ $literal: "$user.id" },
							],
						},
					},
					seen: { $expr: { exists: "$customer.id" } },
					raw: { $literal: { $expr: "$user.id" } },
				},
			},
		});
	});

	test("renames the step and every later read: templates, expressions, conditions, strategies and maps", () => {
		const { spec: next, issues } = renameStep(base, "user", "customer");
		expect(issues).toEqual([]);
		const text = JSON.stringify(next);
		expect(text).not.toContain('"$user');
		expect(text).toContain('"$customer.id"');
		expect(names(next)[0]).toBe("customer");
		expect(next.stages[4]).toEqual({
			charges: {
				map: "$orders.items",
				run: { use: "charge", from: "$parent.customer" },
			},
		});
		expect(validateSpecWith(next, manifest)).toEqual([]);
	});

	test("renames a branch of a parallel stage and what reads it", () => {
		const { spec: next } = renameStep(base, "profile", "enriched");
		expect(JSON.stringify(next.stages[2])).toContain("$enriched.score");
		expect(
			Object.keys((next.stages[1] as { parallel: object }).parallel),
		).toEqual(["enriched", "orders"]);
	});

	test("does not touch literals, nor reads of other names that start the same", () => {
		const tricky: PipeSpec = {
			name: "p",
			stages: [
				{ a: { use: "findUser" } },
				{
					b: {
						value: { keep: { $literal: "$a" }, other: "$ab", mine: "$a.x" },
					},
				},
			],
		};
		expect(renameStep(tricky, "a", "z").spec.stages[1]).toEqual({
			b: { value: { keep: { $literal: "$a" }, other: "$ab", mine: "$z.x" } },
		});
	});

	test("reads inside an inline pipe go through $parent", () => {
		const nested: PipeSpec = {
			name: "p",
			stages: [
				{ a: { use: "findUser" } },
				{
					b: {
						pipe: {
							name: "in",
							stages: [
								{ x: { use: "charge", from: "$parent.a" } },
								{ y: { use: "charge", from: "$x" } },
							],
						},
					},
				},
			],
		};
		const text = JSON.stringify(renameStep(nested, "a", "z").spec);
		expect(text).toContain('"$parent.z"');
		expect(text).toContain('"$x"');
	});

	test("refuses a missing step and a name that is taken or reserved", () => {
		expect(renameStep(base, "nope", "x").issues.map((i) => i.code)).toEqual([
			"unknown_path",
		]);
		expect(
			renameStep(base, "user", "orders").issues.map((i) => i.code),
		).toEqual(["duplicate_key"]);
		expect(
			renameStep(base, "user", "parent").issues.map((i) => i.code),
		).toEqual(["reserved_name"]);
		expect(renameStep(base, "user", "user").issues).toEqual([]);
	});
});

describe("needs", () => {
	const ci: PipeSpec = {
		name: "ci",
		stages: [
			{
				parallel: {
					build: { use: "findUser" },
					lint: { use: "payPix" },
					test: { use: "charge", from: "$build" },
				},
				needs: { test: ["build"] },
			},
			{ done: { value: "$test" } },
		],
	};
	const code = (r: { issues: { code: string }[] }) =>
		r.issues.map((i) => i.code);

	test("setNeeds sets, replaces and clears, keeping the order of the branches", () => {
		const { spec: next, issues } = setNeeds(base, "/stages/1", "orders", [
			"profile",
		]);
		expect(issues).toEqual([]);
		expect((next.stages[1] as { needs: unknown }).needs).toEqual({
			orders: ["profile"],
		});
		expect(base.stages[1]).not.toHaveProperty("needs");
		const cleared = setNeeds(next, "/stages/1", "orders", []).spec;
		expect(cleared.stages[1]).not.toHaveProperty("needs");
		const two = setNeeds(ci, "/stages/0", "lint", ["build"]).spec;
		expect((two.stages[0] as { needs: unknown }).needs).toEqual({
			lint: ["build"],
			test: ["build"],
		});
		expect(validateSpecWith(two, manifest)).toEqual([]);
	});

	test("setNeeds refuses unknown names, itself, duplicates, cycles and a stage that is not a group", () => {
		expect(code(setNeeds(ci, "/stages/0", "test", ["nope"]))).toEqual([
			"invalid_needs",
		]);
		expect(code(setNeeds(ci, "/stages/0", "test", ["test"]))).toEqual([
			"invalid_needs",
		]);
		expect(code(setNeeds(ci, "/stages/0", "test", ["build", "build"]))).toEqual(
			["invalid_needs"],
		);
		const cycle = setNeeds(ci, "/stages/0", "build", ["test"]);
		expect(code(cycle)).toEqual(["invalid_needs"]);
		expect(cycle.spec).toBe(ci);
		expect(code(setNeeds(ci, "/stages/0", "ghost", []))).toEqual([
			"unknown_path",
		]);
		expect(code(setNeeds(ci, "/stages/1", "done", []))).toEqual([
			"invalid_shape",
		]);
		expect(code(setNeeds(ci, "/nowhere", "test", []))).toEqual([
			"invalid_shape",
		]);
	});

	test("validateSpecWith reports a bad needs as invalid_needs", () => {
		const bad = {
			...ci,
			stages: [
				{ ...ci.stages[0], needs: { build: ["test"], test: ["build"] } },
			],
		} as unknown as PipeSpec;
		expect(validateSpecWith(bad, manifest).map((i) => i.code)).toContain(
			"invalid_needs",
		);
	});

	test("renameStep renames a branch in needs and the reads of its ancestors", () => {
		const { spec: next } = renameStep(ci, "build", "compile");
		const group = next.stages[0] as {
			parallel: Record<string, unknown>;
			needs: unknown;
		};
		expect(Object.keys(group.parallel)).toEqual(["compile", "lint", "test"]);
		expect(group.needs).toEqual({ test: ["compile"] });
		expect(group.parallel.test).toEqual({ use: "charge", from: "$compile" });
		const dependent = renameStep(ci, "test", "verify").spec.stages[0] as {
			needs: unknown;
		};
		expect(dependent.needs).toEqual({ verify: ["build"] });
		expect(validateSpecWith(next, manifest)).toEqual([]);
	});

	test("removeBranch drops the branch from needs and the key of the branch", () => {
		const a = removeBranch(ci, 0, "build").spec.stages[0];
		expect(a).not.toHaveProperty("needs");
		const b = removeBranch(ci, 0, "test").spec.stages[0];
		expect(b).not.toHaveProperty("needs");
		const three = setNeeds(ci, "/stages/0", "lint", ["build", "test"]).spec;
		const c = removeBranch(three, 0, "build").spec.stages[0] as {
			needs: unknown;
		};
		expect(c.needs).toEqual({ lint: ["test"] });
	});

	test("unwrapParallel refuses a group with needs", () => {
		const result = unwrapParallel(ci, 0);
		expect(code(result)).toEqual(["invalid_needs"]);
		expect(result.spec).toBe(ci);
	});
});

describe("parallel and map", () => {
	const flat: PipeSpec = {
		name: "p",
		stages: [
			{ a: { use: "findUser" } },
			{ b: { use: "charge", from: "$a" } },
			{ c: { use: "charge", from: "$input.x" } },
			{ d: { use: "charge", from: "$b" } },
		],
	};

	test("wrapInParallel groups next-door stages at the first one's place", () => {
		const { spec: next, issues } = wrapInParallel(flat, [2, 1]);
		expect(issues).toEqual([]);
		expect(next.stages[1]).toEqual({
			parallel: {
				b: { use: "charge", from: "$a" },
				c: { use: "charge", from: "$input.x" },
			},
		});
		expect(next.stages).toHaveLength(3);
	});

	test("wrapInParallel refuses what would break: gaps, groups, and a read between the wrapped", () => {
		const code = (indices: number[], s: PipeSpec = flat) =>
			wrapInParallel(s, indices).issues.map((i) => i.code);
		expect(code([0, 2])).toEqual(["invalid_shape"]);
		expect(code([])).toEqual(["invalid_shape"]);
		expect(code([9])).toEqual(["invalid_shape"]);
		expect(code([1, 2, 3])).toEqual(["unknown_path"]);
		expect(code([0, 1], base)).toEqual(["invalid_shape"]);
	});

	test("unwrapParallel splits a group, in order, unless it settles", () => {
		const { spec: next } = unwrapParallel(base, 1);
		expect(names(next).slice(0, 3)).toEqual(["user", "profile", "orders"]);
		expect(unwrapParallel(base, 0).issues.map((i) => i.code)).toEqual([
			"invalid_shape",
		]);
		const settled: PipeSpec = {
			name: "p",
			stages: [{ parallel: { a: { use: "x" } }, settle: true }],
		};
		expect(unwrapParallel(settled, 0).issues.map((i) => i.code)).toEqual([
			"invalid_policy",
		]);
	});

	test("wrap then unwrap gives the spec back", () => {
		const wrapped = wrapInParallel(flat, [1, 2]).spec;
		expect(unwrapParallel(wrapped, 1).spec).toEqual(flat);
	});

	test("convertToMap turns a step into a map and keeps what it read reachable", () => {
		const { spec: next, issues } = convertToMap(base, 0, "$input.users");
		expect(issues).toEqual([]);
		expect(next.stages[0]).toEqual({
			user: {
				map: "$input.users",
				run: { use: "findUser", from: "$parent.input.userId" },
			},
		});
		expect(validateSpecWith(next, manifest)).toEqual([]);
	});

	test("convertToMap refuses a group, bad items and a read of $parent", () => {
		const code = (s: PipeSpec, at: number, items: unknown) =>
			convertToMap(s, at, items).issues.map((i) => i.code);
		expect(code(base, 1, "$input.l")).toEqual(["invalid_shape"]);
		expect(code(base, 0, "list")).toEqual(["invalid_path"]);
		expect(code(base, 9, "$l")).toEqual(["invalid_shape"]);
		const parent: PipeSpec = {
			name: "p",
			stages: [{ a: { use: "charge", from: "$parent.x" } }],
		};
		expect(code(parent, 0, "$input.l")).toEqual(["unknown_path"]);
	});

	test("the specs made by the operations are specs pipe.fromJSON loads", () => {
		const registry = {
			functions: Object.fromEntries(
				Object.keys(manifest.functions).map((name) => [name, () => 1]),
			),
			pipes: {
				enrich: pipe("enrich")({ a: () => 1 }),
				pay: pipe("pay")({ a: () => 1 }),
			},
		};
		const next = convertToMap(
			renameStep(base, "user", "customer").spec,
			0,
			"$input.users",
		).spec;
		expect(() => pipe.fromJSON(next, registry)).not.toThrow();
	});
});

describe("setPolicy", () => {
	test("sets and removes policy keys on a node, a when and a map", () => {
		const retried = setPolicy(base, "/stages/0/user", {
			retry: { times: 3, delay: 10 },
			timeout: 500,
		});
		expect(retried.issues).toEqual([]);
		expect(retried.spec.stages[0]).toEqual({
			user: {
				use: "findUser",
				from: "$input.userId",
				retry: { times: 3, delay: 10 },
				timeout: 500,
			},
		});
		const cleared = setPolicy(retried.spec, "/stages/0/user", {
			retry: undefined,
		});
		expect(JSON.stringify(cleared.spec.stages[0])).not.toContain("retry");
		expect(
			setPolicy(base, "/stages/4/charges", { concurrency: 4, settle: true })
				.issues,
		).toEqual([]);
		expect(
			setPolicy(base, "/stages/1", { concurrency: 1 }).spec.stages[1],
		).toMatchObject({ concurrency: 1 });
		expect(setPolicy(base, "/stages/2/review", { timeout: 5 }).issues).toEqual(
			[],
		);
	});

	test("refuses a key the block does not take, and a pointer that is no block", () => {
		const code = (pointer: string, patch: object) =>
			setPolicy(base, pointer, patch).issues.map((i) => i.code);
		expect(code("/stages/5/result", { retry: { times: 1 } })).toEqual([
			"invalid_policy",
		]);
		expect(code("/stages/3/payment", { timeout: 1 })).toEqual([
			"invalid_shape",
		]);
		expect(code("/stages/0/user/from", { timeout: 1 })).toEqual([
			"invalid_shape",
		]);
		expect(code("/stages/0/user", { concurrency: 2 })).toEqual([
			"invalid_policy",
		]);
		expect(
			setPolicy(base, "/stages/5/result", { retry: { times: 1 } }).spec,
		).toBe(base);
	});

	test("the original spec is never changed", () => {
		expect(base).toEqual(spec);
	});
});
