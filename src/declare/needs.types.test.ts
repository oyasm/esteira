/**
 * Type tests of `needs` in a parallel group, checked by `bun check` (docs/plans/prova-needs): a function branch
 * with needs annotates its state, and the annotation is checked against the state before the group plus the outputs
 * of its ancestors (the transitive closure of needs), their outcomes with settle. The cases are about the types and
 * live in a function that never runs.
 */
import { expect, test } from "bun:test";
import { pipe, type StateAt } from "../index";

type Repo = { url: string };
type Build = { id: number };
type Report = { passed: number };
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
type Equal<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;

declare function buildApp(s: { input: Repo }): Promise<Build>;
declare function runLint(s: { input: Repo }): Promise<boolean>;
declare function runTests(b: Build): Promise<Report>;
declare function ship(b: Build, r: Report): Promise<string>;

function needsCases() {
	// ---- the annotation that matches compiles; ancestors are transitive ----
	const ci = pipe<Repo>("ci")(
		{
			parallel: {
				build: buildApp,
				lint: runLint,
				test: (s: { input: Repo; build: Build }) => runTests(s.build),
				// needs test only, and still sees build: an ancestor through test
				deploy: (s: { build: Build; test: Report; lint: boolean }) =>
					ship(s.build, s.test),
			},
			needs: { test: ["build"], deploy: ["test", "lint"] },
			concurrency: 2,
		},
		{ report: (s) => s.deploy.length + s.test.passed },
	);
	// Added does not change: one key per branch, with its output.
	const added: Equal<
		StateAt<typeof ci, "report">["deploy" | "test" | "build" | "lint"],
		string | Report | Build | boolean
	> = true;

	// ---- with settle, the ancestors are outcomes ----
	pipe<Repo>("ci-settle")({
		parallel: {
			build: buildApp,
			test: (s: { input: Repo; build: Outcome<Build> }) =>
				s.build.ok ? runTests(s.build.value) : { passed: 0 },
		},
		needs: { test: ["build"] },
		settle: true,
	});
	pipe<Repo>("ci-settle-wrong")({
		parallel: {
			build: buildApp,
			// @ts-expect-error with settle the ancestor is an outcome, not the value
			test: (s: { build: Build }) => runTests(s.build),
		},
		needs: { test: ["build"] },
		settle: true,
	});

	// ---- an unannotated branch with needs is typed by the state before the group ----
	pipe<Repo>("ci-plain")({
		parallel: { build: buildApp, test: (s) => s.input.url },
		needs: { test: ["build"] },
	});
	pipe<Repo>("ci-plain-typo")({
		// @ts-expect-error the output of a sibling is not inferred inline: annotate the state
		parallel: { build: buildApp, test: (s) => s.build },
		needs: { test: ["build"] },
	});

	// ---- wrong annotations ----
	pipe<Repo>("e-type")({
		parallel: {
			build: buildApp,
			// @ts-expect-error build gives Build, not string
			test: (s: { build: string }) => s.build,
		},
		needs: { test: ["build"] },
	});
	pipe<Repo>("e-not-needed")({
		parallel: {
			build: buildApp,
			lint: runLint,
			// @ts-expect-error lint is not among what test needs
			test: (s: { build: Build; lint: boolean }) => s.lint,
		},
		needs: { test: ["build"] },
	});
	pipe<Repo>("e-no-needs")({
		parallel: {
			build: buildApp,
			// @ts-expect-error without needs a branch sees only the state before the group
			test: (s: { build: Build }) => s.build,
		},
	});

	// ---- wrong needs ----
	pipe<Repo>("e-name")({
		parallel: { build: buildApp, test: (_s: { input: Repo }) => 1 },
		// @ts-expect-error "nope" is not a branch of the group
		needs: { test: ["nope"] },
	});
	pipe<Repo>("e-key")({
		parallel: { build: buildApp, test: (_s: { input: Repo }) => 1 },
		// @ts-expect-error the key "nope" is not a branch of the group
		needs: { nope: ["build"] },
	});
	pipe<Repo>("e-self")({
		parallel: { build: buildApp, test: (_s: { input: Repo }) => 1 },
		// @ts-expect-error a branch cannot need itself
		needs: { test: ["test"] },
	});
	pipe<Repo>("e-cycle")({
		parallel: { a: (_s: { input: Repo }) => 1, b: (_s: { input: Repo }) => 2 },
		// @ts-expect-error a needs b and b needs a
		needs: { a: ["b"], b: ["a"] },
	});

	// ---- sync ----
	pipe.sync<number>("sync-needs")({
		parallel: {
			a: (s) => s.input + 1,
			b: (s: { input: number; a: number }) => s.a * 2,
		},
		needs: { b: ["a"] },
	});
	pipe.sync<number>("e-sync")({
		parallel: {
			a: (s) => s.input + 1,
			// @ts-expect-error an async branch in a sync pipe, annotated or not
			b: async (s: { a: number }) => s.a,
		},
		needs: { b: ["a"] },
	});
	return added;
}

test("needs type cases are checked by bun check", () => {
	expect(typeof needsCases).toBe("function");
});
