/**
 * Microbenchmark of the engine, in microseconds per run. Imports the source, not dist.
 *
 *   bun scripts/bench.ts             # prints the table
 *   bun scripts/bench.ts --save      # writes bench.baseline.json
 *   bun scripts/bench.ts --compare   # exits 1 when a scenario is more than 10% slower than the baseline
 *   bun scripts/bench.ts --compare --threshold=30   # same, with a 30% margin
 *
 * Each scenario is measured 5 times and the median is kept, to damp noise. Scenarios under 0.2 us are
 * reported but never fail the comparison: at that size the timer noise is larger than the 10% margin.
 */
import { pipe } from "../src/index";
import { monitor } from "../src/observe";

const REPETITIONS = 5;
const SAMPLE_MS = 120;
const WARMUP_MS = 40;
/** --threshold=N sets the allowed slowdown in percent (default 10). The per-commit gate uses a looser value on a busy machine. */
const thresholdArg = Bun.argv.find((arg) => arg.startsWith("--threshold="));
const TOLERANCE =
	1 + Number(thresholdArg?.slice("--threshold=".length) ?? 10) / 100;
const FLOOR_US = 0.2;
const baselineUrl = new URL("../bench.baseline.json", import.meta.url);

type Scenario = { name: string; run: () => unknown };

/** Stores a result somewhere visible so the engine cannot optimise the run away. */
const keep = (value: unknown) => {
	(globalThis as { __benchSink?: unknown }).__benchSink = value;
};

// ---------- subjects ----------

const inc = (s: { input: number }) => s.input + 1;
const chain5 = (n: number) => {
	const a = n + 1;
	const b = a + 1;
	const c = b + 1;
	const d = c + 1;
	return d + 1;
};

const asyncFive = pipe<number, number>("five")(
	{ a: (s) => s.input + 1 },
	{ b: (s) => s.a + 1 },
	{ c: (s) => s.b + 1 },
	{ d: (s) => s.c + 1 },
	{ e: (s) => s.d + 1 },
);
const syncFive = pipe.sync<number, number>("five")(
	{ a: (s) => s.input + 1 },
	{ b: (s) => s.a + 1 },
	{ c: (s) => s.b + 1 },
	{ d: (s) => s.c + 1 },
	{ e: (s) => s.d + 1 },
);
const promiseFive = pipe<number, number>("promiseFive")(
	{ a: async (s) => s.input + 1 },
	{ b: async (s) => s.a + 1 },
	{ c: async (s) => s.b + 1 },
	{ d: async (s) => s.c + 1 },
	{ e: async (s) => s.d + 1 },
);
const twelve = pipe<number, number>("twelve")(
	{ s1: inc },
	{ s2: (s) => s.s1 + 1 },
	{ s3: (s) => s.s2 + 1 },
	{ s4: (s) => s.s3 + 1 },
	{ s5: (s) => s.s4 + 1 },
	{ s6: (s) => s.s5 + 1 },
	{ s7: (s) => s.s6 + 1 },
	{ s8: (s) => s.s7 + 1 },
	{ s9: (s) => s.s8 + 1 },
	{ s10: (s) => s.s9 + 1 },
	{ s11: (s) => s.s10 + 1 },
	{ s12: (s) => s.s11 + 1 },
);

let flaky = 0;
/** Built once: capturing a stack trace per throw would dominate the scenario, and it is not the engine's cost. */
const flakyError = new Error("flaky");
const retrying = pipe<number, number>("retrying")(
	{
		first: {
			run: (s) => {
				flaky++;
				if (flaky % 2 === 1) throw flakyError;
				return s.input + 1;
			},
			retry: { times: 1 },
		},
	},
	{ second: (s) => s.first + 1 },
);

const child = pipe<number, number>("child")(
	{ x: (s) => s.input * 2 },
	{ y: (s) => s.x + 1 },
);
const mixed = pipe<number, number>("mixed")(
	{ start: (s) => s.input + 1 },
	{
		parallel: {
			left: (s) => s.start + 1,
			right: (s) => s.start + 2,
			nested: { pipe: child, from: (s) => s.start },
		},
	},
	{
		pick: {
			strategy: (s) => (s.left % 2 === 0 ? "even" : "odd"),
			cases: {
				even: (s) => s.left + s.right,
				odd: (s) => s.left - s.right,
			},
		},
	},
	{ maybe: { when: (s) => s.pick > 0, then: (s) => s.pick + s.nested } },
	{ done: (s) => (s.maybe ?? 0) + s.pick },
);

const noop = () => {};
/** A clock whose sleep returns at once, so the retry scenario measures the engine and not the timer. */
const instantClock = {
	now: () => performance.now(),
	sleep: async () => {},
};
const liveMonitor = monitor();
let runCounter = 0;

const allScenarios: Scenario[] = [
	{ name: "by hand, 5 steps", run: () => keep(chain5(1)) },
	{
		name: "async pipe, 5 sync steps (fast path)",
		run: () => keep(asyncFive.run(1)),
	},
	{ name: "pipe.sync, 5 steps", run: () => keep(syncFive.run(1)) },
	{ name: "async pipe, 5 async steps", run: () => promiseFive.run(1) },
	{
		name: "5 sync steps + empty observer",
		run: () => keep(asyncFive.run(1, { observers: [noop] })),
	},
	{
		name: "5 sync steps + capture: true",
		run: () => keep(asyncFive.run(1, { observers: [noop], capture: true })),
	},
	{
		name: "5 sync steps + monitor()",
		run: () =>
			keep(
				asyncFive.run(1, {
					observers: [liveMonitor],
					runId: `bench-${runCounter++}`,
				}),
			),
	},
	{
		name: "5 sync steps + onSnapshot",
		run: () => keep(asyncFive.run(1, { onSnapshot: noop })),
	},
	{
		name: "2 steps with a retry",
		run: () => retrying.run(1, { clock: instantClock }),
	},
	{ name: "mixed (parallel+subpipe+strategy+when)", run: () => mixed.run(1) },
	{
		name: "mixed + monitor()",
		run: () =>
			mixed.run(1, {
				observers: [liveMonitor],
				runId: `bench-mixed-${runCounter++}`,
			}),
	},
	{ name: "12 sync steps", run: () => keep(twelve.run(1)) },
];

// `--only=text` keeps the scenarios whose name contains the text (for looking at one in isolation).
const only = (globalThis as { process?: { argv?: string[] } }).process?.argv
	?.find((arg) => arg.startsWith("--only="))
	?.slice("--only=".length);
const scenarios = allScenarios.filter(
	(s) => only === undefined || s.name.includes(only),
);

// ---------- measuring ----------

/** Runs `run` back to back for about `ms`, awaiting promises, and returns the microseconds per run. */
async function sample(run: () => unknown, ms: number): Promise<number> {
	let count = 0;
	const start = performance.now();
	let now = start;
	while (now - start < ms) {
		for (let i = 0; i < 200; i++) {
			const result = run();
			if (result instanceof Promise) await result;
		}
		count += 200;
		now = performance.now();
	}
	return ((now - start) * 1000) / count;
}

const median = (times: number[]): number =>
	[...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] as number;

/** Warms a scenario up, then keeps the median of its repetitions. */
async function measure(scenario: Scenario): Promise<number> {
	await sample(scenario.run, WARMUP_MS);
	const times: number[] = [];
	for (let i = 0; i < REPETITIONS; i++)
		times.push(await sample(scenario.run, SAMPLE_MS));
	return median(times);
}

async function measureAll(): Promise<Record<string, number>> {
	const results: Record<string, number> = {};
	for (const scenario of scenarios)
		results[scenario.name] = await measure(scenario);
	return results;
}

// ---------- reporting ----------

const args = new Set(
	(globalThis as { process?: { argv?: string[] } }).process?.argv?.slice(2),
);
const exit = (code: number): never =>
	(
		globalThis as unknown as { process: { exit(code: number): never } }
	).process.exit(code);

/**
 * A scenario that looks slower is measured again (up to RECHECKS times) and the best median counts: a noisy
 * machine makes a run slower, never faster, so the best of a few medians is the closest to the true cost.
 */
const RECHECKS = 3;
async function recheck(
	scenario: Scenario,
	first: number,
	before: number,
): Promise<number> {
	let best = first;
	for (let i = 0; i < RECHECKS && best / before > TOLERANCE; i++)
		best = Math.min(best, await measure(scenario));
	return best;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const results = await measureAll();
const width = Math.max(...scenarios.map((s) => s.name.length));

if (args.has("--compare")) {
	const baseline = (await Bun.file(baselineUrl).json()) as Record<
		string,
		number
	>;
	let regressions = 0;
	console.log(`${"scenario".padEnd(width)}  baseline      now   change`);
	for (const { name } of scenarios) {
		const before = baseline[name];
		const scenario = scenarios.find((s) => s.name === name) as Scenario;
		const now =
			before === undefined
				? (results[name] as number)
				: await recheck(scenario, results[name] as number, before);
		if (before === undefined) {
			console.log(
				`${name.padEnd(width)}  (not in the baseline) ${now.toFixed(3)} us`,
			);
			continue;
		}
		const ratio = now / before;
		const small = Math.max(now, before) < FLOOR_US;
		const worse = ratio > TOLERANCE && !small;
		if (worse) regressions++;
		const note = worse
			? "  REGRESSION"
			: small
				? "  (under 0.2 us, not enforced)"
				: "";
		console.log(
			`${name.padEnd(width)}  ${before.toFixed(3).padStart(8)}  ${now.toFixed(3).padStart(7)}  ${((ratio - 1) * 100).toFixed(1).padStart(6)}%${note}`,
		);
	}
	if (regressions > 0) {
		console.log(
			`\n${regressions} scenario(s) more than ${Math.round((TOLERANCE - 1) * 100)}% slower than the baseline`,
		);
		exit(1);
	}
	console.log(`\nwithin ${Math.round((TOLERANCE - 1) * 100)}% of the baseline`);
} else {
	for (const { name } of scenarios)
		console.log(
			`${name.padEnd(width)}  ${(results[name] as number).toFixed(3).padStart(8)} us/run`,
		);
	if (args.has("--save")) {
		const rounded = Object.fromEntries(
			Object.entries(results).map(([k, v]) => [k, round(v)]),
		);
		await Bun.write(baselineUrl, `${JSON.stringify(rounded, null, "\t")}\n`);
		console.log("\nwrote bench.baseline.json");
	}
}
