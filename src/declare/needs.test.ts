import { describe, expect, test } from "bun:test";
import { pipe } from "../compose";
import { EsteiraError } from "../domain/errors";
import { structureOf, versionOf } from "../domain/version";
import { compiledOf } from "./pipe";

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

const noop = () => 1;
const branches = { a: noop, b: noop, c: noop };

/** Declares a group with the needs given (untyped, as JSON would) and returns the declaration error. */
function needsError(
	needs: unknown,
	stage: Record<string, unknown> = {},
): { code: string; path: string; message: string } {
	try {
		pipe("p")({ parallel: branches, needs, ...stage } as never);
	} catch (error) {
		if (error instanceof EsteiraError && error.code === "declaration")
			return {
				code: error.details.code,
				path: error.details.path,
				message: error.message,
			};
		throw error;
	}
	throw new Error("expected a declaration error");
}

describe("needs in a parallel group (declaration)", () => {
	test('a cycle, a self dependency, a name that is not a sibling and a bad shape are "invalid-needs" at the group', () => {
		const at = (message: string) => ({
			code: "invalid-needs",
			path: "(a+b+c)",
			message: `esteira: ${message} (pipe "p" at "(a+b+c)")`,
		});
		expect(needsError({ a: ["b"], b: ["c"], c: ["a"] })).toEqual(
			at("needs forms a cycle: a -> b -> c -> a"),
		);
		expect(needsError({ b: ["b"] })).toEqual(at('"b" cannot need itself'));
		expect(needsError({ b: ["nope"] })).toEqual(
			at('"b" needs "nope", which is not a branch of the group'),
		);
		expect(needsError({ nope: ["a"] })).toEqual(
			at('needs names "nope", which is not a branch of the group'),
		);
		expect(needsError({ b: ["a", "a"] })).toEqual(
			at('"b" needs "a" more than once'),
		);
		for (const bad of [["a"], "a", null, 3]) {
			expect(needsError(bad).code).toBe("invalid-needs");
		}
		expect(needsError({ b: "a" })).toEqual(
			at('needs of "b" must be an array of branch names'),
		);
		expect(needsError({ b: [1] })).toEqual(
			at('needs of "b" must be an array of branch names'),
		);
	});

	test("the keys a parallel stage accepts include needs", () => {
		expect(() => pipe("p")({ parallel: branches, need: {} } as never)).toThrow(
			"accepts only parallel, concurrency, settle and needs",
		);
	});

	test("describe() has needs in the policy of the group, by branch in declaration order", () => {
		const p = pipe<number>("ci")({
			parallel: {
				build: (s) => s.input,
				lint: () => true,
				test: (s: { build: Outcome<number> }) => s.build.ok,
				deploy: (s: { test: Outcome<boolean>; lint: Outcome<boolean> }) =>
					s.test.ok,
			},
			needs: { deploy: ["test", "lint"], test: ["build"] },
			concurrency: 2,
			settle: true,
		});
		const [group] = p.describe().children;
		expect(group?.policy).toEqual({
			concurrency: 2,
			settle: true,
			needs: { test: ["build"], deploy: ["test", "lint"] },
		});
		expect(Object.keys(group?.policy?.needs ?? {})).toEqual(["test", "deploy"]);
	});

	test("the compiled group keeps needs frozen; a branch can only be read through compiledOf", () => {
		const p = pipe<number>("frozen")({
			parallel: { a: noop, b: (s: { a: number }) => s.a },
			needs: { b: ["a"] },
		});
		const group = compiledOf(p).root.stages[0];
		expect(group?.kind).toBe("parallel");
		const needs = group?.kind === "parallel" ? group.needs : undefined;
		expect(needs).toEqual({ b: ["a"] });
		expect(Object.isFrozen(needs)).toBe(true);
		expect(Object.isFrozen(needs?.b)).toBe(true);
	});

	test("the version of a group without needs does not change; needs changes it", () => {
		const plain = pipe("v")({ parallel: branches });
		const empty = pipe("v")({ parallel: branches, needs: {} } as never);
		const emptyLists = pipe("v")({
			parallel: branches,
			needs: { a: [] },
		} as never);
		const withNeeds = pipe("v")({
			parallel: branches,
			needs: { b: ["a"] },
		} as never);
		const other = pipe("v")({
			parallel: branches,
			needs: { c: ["a"] },
		} as never);
		const v = (p: object) => versionOf(compiledOf(p as never));
		expect(v(empty)).toBe(v(plain));
		expect(v(emptyLists)).toBe(v(plain));
		expect(empty.describe()).toEqual(plain.describe());
		expect(v(withNeeds)).not.toBe(v(plain));
		expect(v(withNeeds)).not.toBe(v(other));
		const [group] = (
			structureOf(compiledOf(withNeeds as never)) as {
				children: Record<string, unknown>[];
			}
		).children;
		expect(group?.needs).toEqual({ b: ["a"] });
		expect(group && "settle" in group).toBe(false);
	});

	test("needs is accepted in a sync pipe", () => {
		const p = pipe.sync<number>("sync")({
			parallel: { a: (s) => s.input, b: (s: { a: number }) => s.a + 1 },
			needs: { b: ["a"] },
		});
		expect(p.run(1)).toEqual({ a: 1, b: 2 });
	});
});
