/**
 * Equivalence of toTypeScript and fromJSON: for every golden spec (tests/golden/specs) and the example specs,
 * the generated module is written to .tmp, type-checked with the tsc of the repository, imported, and run
 * with the inputs, signals and registry of the spec next to the pipe fromJSON builds; output, status, waits,
 * failure path, the calls the registry recorded and the path of every event must be the same.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EsteiraError, failureOf, pipe } from "@esteira/core";
import type { PipeSpec } from "@esteira/core/spec";
import { recordEvents } from "@esteira/core/testing";
import { CASES, type Run, registryOf, sourceOf } from "./fixtures/cases";
import * as examples from "./fixtures/examples";
import { toTypeScript } from "./index";

/** What both pipes are used through. */
interface Runnable {
	run(input: unknown, options?: object): unknown;
	resume(snapshot: unknown, options?: object): unknown;
}

const DIR = new URL("../.tmp/equivalence/", import.meta.url).pathname;
const TSCONFIG = {
	extends: "../../tsconfig.json",
	compilerOptions: {
		paths: {
			"@esteira/core": ["../../../../src/index.ts"],
			"@esteira/core/spec": ["../../../../src/spec/index.ts"],
			"@esteira/core/testing": ["../../../../src/testing/index.ts"],
		},
	},
	include: ["*.ts"],
	exclude: [],
};

let typecheck = { exitCode: 0, output: "" };

beforeAll(async () => {
	Bun.spawnSync(["rm", "-rf", DIR]);
	for (const c of CASES) await Bun.write(`${DIR}${c.name}.ts`, sourceOf(c));
	await Bun.write(`${DIR}tsconfig.json`, JSON.stringify(TSCONFIG, null, "\t"));
	const tsc = Bun.spawnSync([
		process.execPath,
		"x",
		"tsc",
		"--noEmit",
		"-p",
		DIR,
	]);
	typecheck = {
		exitCode: tsc.exitCode,
		output: `${tsc.stdout.toString()}${tsc.stderr.toString()}`,
	};
});

afterAll(() => {
	Bun.spawnSync(["rm", "-rf", DIR]);
});

/** A fixed now (deadlines of waits are compared) and real sleeps (retry delays, timeouts). */
const clock = {
	now: () => 10,
	sleep: (ms: number) =>
		new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

function eventsOf(recorder: ReturnType<typeof recordEvents>): string[] {
	return recorder.events
		.map((event) => ({
			type: event.type,
			path: "path" in event ? String(event.path) : "",
			status: "status" in event ? String(event.status) : "",
		}))
		.map((event) => `${event.type} ${event.path} ${event.status}`);
}

interface Ending {
	status: string;
	output?: unknown;
	error?: string;
	failedAt?: string;
	waits?: unknown[];
	tokens: string[];
	snapshot?: unknown;
}

function endingOf(
	settled: { ok: true; value: unknown } | { ok: false; error: unknown },
): Ending {
	if (settled.ok) return { status: "ok", output: settled.value, tokens: [] };
	const error = settled.error;
	if (error instanceof EsteiraError && error.code === "suspended") {
		const waits = error.details.waits;
		return {
			status: "suspended",
			waits: waits.map(({ path, data, deadline }) => ({
				path,
				data,
				deadline,
			})),
			tokens: waits.map((wait) => wait.token),
			snapshot: error.details.snapshot,
		};
	}
	const failedAt = failureOf(error)?.path;
	return {
		status: "error",
		error: String(error),
		...(failedAt !== undefined ? { failedAt } : {}),
		tokens: [],
	};
}

async function settle(work: () => unknown) {
	try {
		return { ok: true as const, value: await work() };
	} catch (error) {
		return { ok: false as const, error };
	}
}

/** Runs once, and resumes a suspension when the run has a signal: the endings, calls and events. */
async function play(target: Runnable, run: Run) {
	examples.reset();
	const recorder = recordEvents();
	const options = {
		observers: [recorder],
		clock,
		...(run.parent !== undefined ? { parent: run.parent } : {}),
	};
	const first = endingOf(await settle(() => target.run(run.input, options)));
	const endings = [first];
	const events = eventsOf(recorder);
	recorder.clear();
	if (run.signal !== undefined && first.status === "suspended") {
		const signals = Object.fromEntries(
			first.tokens.map((token) => [token, run.signal]),
		);
		const resumed = await settle(() =>
			target.resume(first.snapshot, { ...options, signals }),
		);
		endings.push(endingOf(resumed));
	}
	return {
		endings: endings.map(
			({ tokens: _tokens, snapshot: _snapshot, ...rest }) => rest,
		),
		calls: examples.calls,
		events: [...events, ...eventsOf(recorder)],
	};
}

describe("toTypeScript and fromJSON", () => {
	test("every generated module type-checks with the tsc of the repository", () => {
		expect(typecheck.output).toBe("");
		expect(typecheck.exitCode).toBe(0);
	});

	for (const c of CASES) {
		test(`${c.name}: the generated pipe runs as the one fromJSON builds`, async () => {
			const module = await import(`${DIR}${c.name}.ts`);
			const generated: Runnable = module.generated;
			const loaded: Runnable = pipe.fromJSON(c.spec, registryOf(c));
			for (const run of c.runs)
				expect(await play(generated, run)).toEqual(await play(loaded, run));
		});
	}

	test("the runs reach what they are meant to", async () => {
		const loaded = (name: string) => {
			const c = CASES.find((each) => each.name === name);
			if (c === undefined) throw new Error(name);
			return { target: pipe.fromJSON(c.spec, registryOf(c)), runs: c.runs };
		};
		const statuses = async (name: string) => {
			const { target, runs } = loaded(name);
			const plays = [];
			for (const run of runs) plays.push(await play(target, run));
			return plays.map((p) => p.endings.map((e) => e.status));
		};
		expect(await statuses("long")).toEqual([
			["suspended", "ok"],
			["suspended", "error"],
		]);
		expect(await statuses("approvals")).toEqual([
			["suspended", "ok"],
			["suspended", "error"],
		]);
		expect(await statuses("booking")).toEqual([["error"]]);
		expect(await statuses("policies")).toEqual([["ok"], ["ok"]]);
	});

	test("a parallel group with needs describes the same as the one fromJSON builds", async () => {
		for (const name of ["graph", "graphSettled"]) {
			const c = CASES.find((each) => each.name === name);
			if (c === undefined) throw new Error(name);
			const module = await import(`${DIR}${name}.ts`);
			const loaded = pipe.fromJSON(c.spec, registryOf(c));
			expect(module.generated.describe()).toEqual(loaded.describe());
			expect(sourceOf(c)).toContain("needs: {");
		}
	});

	test("a spec over 12 stages is one chain of .pipe(...) with the paths of the spec", () => {
		const c = CASES.find((each) => each.name === "long");
		if (c === undefined) throw new Error("no long case");
		const source = sourceOf(c);
		expect(source).toContain('export const generated = pipe<unknown>("long")(');
		expect(source.match(/^\)\.pipe\(/gm)).toHaveLength(2);
		expect(source).not.toContain("part1");
		expect(source).not.toContain("carry");
		expect(source).not.toContain("satisfies");
	});

	test("a chain whose spec names an output type ends in satisfies Pipe<Entry, Output>", () => {
		const stages = Array.from({ length: 14 }, (_, i) => ({
			[`s${i + 1}`]: { value: i },
		}));
		const source = toTypeScript({ name: "named", stages } as PipeSpec, {
			imports: { types: { Order: { from: "./t" }, Receipt: { from: "./t" } } },
			typeNames: { entry: "Order", output: "Receipt" },
		});
		expect(source).toContain(
			'import { type Pipe, pipe } from "@esteira/core";',
		);
		expect(source).toContain('export const named = pipe<Order>("named")(');
		expect(source).toContain(") satisfies Pipe<Order, Receipt>;");
	});
});
