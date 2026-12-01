/**
 * A CI pipe: a checkout, then a parallel group whose branches depend on each other with `needs`
 * (build and lint start together; test waits for build; deploy waits for build, test and lint). The steps
 * run real, short processes with `spawn` and hand them `ctx.signal`, so an abort kills the process. The tree
 * is redrawn on every event; one scenario succeeds, one fails (test fails, deploy never starts) and one
 * fails, is saved as a snapshot (through JSON) and resumes with a rerun of the test.
 *
 *   bun examples/ci.ts [ok | error | resume | all] [--plain] [--fast]
 *
 * --plain prints only the final tree of each scenario (also the default when stdout is not a terminal);
 * --fast shortens the processes.
 */
import { spawn } from "node:child_process";
import { failureOf, pipe, type Snapshot } from "../src/index";
import { monitor, renderTree } from "../src/observe";

// ---------- arguments ----------

const argv: readonly string[] =
	(globalThis as { process?: { argv?: string[] } }).process?.argv?.slice(2) ??
	[];
const plain =
	argv.includes("--plain") ||
	!(globalThis as { process?: { stdout?: { isTTY?: boolean } } }).process
		?.stdout?.isTTY;
const fast = argv.includes("--fast");
const scenario = argv.find((arg) => !arg.startsWith("--")) ?? "all";

// ---------- the processes ----------

/**
 * Runs a short node process that lives `ms` milliseconds and exits with `code`. The signal of the step goes
 * to `spawn`: when Esteira aborts it (timeout, abort of the run, a failing sibling), the process is killed.
 */
function job(
	ctx: { signal: AbortSignal },
	name: string,
	ms: number,
	code = 0,
): Promise<void> {
	const wait = fast ? Math.min(ms, 40) : ms;
	return new Promise<void>((resolve, reject) => {
		const child = spawn(
			process.execPath,
			["-e", `setTimeout(() => process.exit(${code}), ${wait})`],
			{ signal: ctx.signal, stdio: "ignore" },
		);
		// an abort emits "error" (AbortError) before the process has exited: settle on "close" only, so
		// timeout { ms, settle: true } releases the retry after the process is gone; "error" matters for spawn failures
		child.on("error", (error) =>
			ctx.signal.aborted ? undefined : reject(error),
		);
		child.on("close", (status) =>
			ctx.signal.aborted
				? reject(ctx.signal.reason)
				: status === 0
					? resolve()
					: reject(new Error(`${name} exited with code ${status}`)),
		);
	});
}

// ---------- the domain ----------

interface Repo {
	url: string;
	ref: string;
}
interface Source {
	dir: string;
	sha: string;
}
interface Build {
	artifact: string;
}
interface Tested {
	passed: number;
}
interface Release {
	url: string;
}

/** How many times each step ran, to show that resume does not run completed steps again. */
const calls = { checkout: 0, build: 0, lint: 0, test: 0, deploy: 0 };
/** Whether the tests fail; the resume scenario fixes it between the two runs. */
let testsFail = true;

const ci = pipe<Repo, Release>("ci")(
	{
		source: async (s, ctx): Promise<Source> => {
			calls.checkout++;
			await job(ctx, "checkout", 150);
			return { dir: `/work/${s.input.ref}`, sha: "9f3c2ab" };
		},
	},
	{
		parallel: {
			build: {
				run: async (s, ctx): Promise<Build> => {
					calls.build++;
					await job(ctx, "build", 400);
					return { artifact: `${s.source.dir}/dist.tgz` };
				},
				// the attempt fails with "timeout" at once, and the process is killed through ctx.signal
				timeout: { ms: 10_000, settle: true },
			},
			lint: async (_s, ctx) => {
				calls.lint++;
				await job(ctx, "lint", 250);
				return { warnings: 2 };
			},
			// a branch with needs annotates `s`: the state before the group plus the outputs of its needs
			test: async (
				s: { source: Source; build: Build },
				ctx,
			): Promise<Tested> => {
				calls.test++;
				await job(ctx, "test", 300, testsFail ? 1 : 0);
				return { passed: s.build.artifact.length };
			},
			deploy: async (
				s: {
					source: Source;
					build: Build;
					lint: { warnings: number };
					test: Tested;
				},
				ctx,
			): Promise<Release> => {
				calls.deploy++;
				await job(ctx, "deploy", 200);
				return { url: `https://ci.example/${s.source.sha}` };
			},
		},
		needs: { test: ["build"], deploy: ["build", "test", "lint"] },
		concurrency: 2,
	},
	{ released: (s) => s.deploy },
);

// ---------- watching ----------

const live = monitor();
const tree = (runId: string) => renderTree(ci.describe(), live.get(runId));

if (!plain) {
	live.subscribe((event) => {
		console.log(`\x1b[2J\x1b[H${tree(event.runId)}`);
	});
}

const repo: Repo = { url: "git@example.com:acme/app.git", ref: "main" };

// ---------- scenarios ----------

const scenarios: Record<string, () => Promise<void>> = {
	/** Everything passes: build and lint start together, test after build, deploy after all three. */
	async ok() {
		testsFail = false;
		const release = await ci.run(repo, { runId: "ok-run", observers: [live] });
		console.log(`${plain ? "" : "\n"}== ok ==`);
		console.log(tree("ok-run"));
		console.log(`release: ${JSON.stringify(release)}`);
	},
	/** The tests fail: the group rejects with that error, deploy never starts and ends skipped. */
	async error() {
		testsFail = true;
		let error: unknown;
		try {
			await ci.run(repo, { runId: "error-run", observers: [live] });
		} catch (caught) {
			error = caught;
		}
		console.log(`${plain ? "" : "\n"}== error ==`);
		console.log(tree("error-run"));
		console.log(`failed with: ${String(error)}`);
		console.log(`failureOf(error): ${JSON.stringify(failureOf(error))}`);
	},
	/**
	 * The tests fail, the last snapshot goes through JSON (as if stored in a file or a database), the tests
	 * are fixed, and the run resumes from the snapshot with a rerun of the test. Build and lint, which
	 * completed, are restored and do not run again; the test and then the deploy run.
	 */
	async resume() {
		testsFail = true;
		let last: Snapshot<typeof ci> | undefined;
		let error: unknown;
		const first = "resume-run";
		try {
			await ci.run(repo, {
				runId: first,
				observers: [live],
				onSnapshot: (snapshot) => {
					last = snapshot;
				},
			});
		} catch (caught) {
			error = caught;
		}
		console.log(`${plain ? "" : "\n"}== resume: first run ==`);
		console.log(tree(first));
		console.log(`failed with: ${String(error)}`);
		if (!last) throw new Error("no snapshot was taken");

		const stored = JSON.stringify(last);
		const snapshot = JSON.parse(stored) as Snapshot<typeof ci>;
		console.log(
			`snapshot: at=${snapshot.at} runId=${snapshot.runId} (${stored.length} bytes of JSON)`,
		);

		testsFail = false;
		const before = { ...calls };
		const release = await ci.resume(snapshot, {
			observers: [live],
			rerun: ["test"],
		});
		console.log(`\n== resume: resumed run ==`);
		console.log(tree(snapshot.runId));
		console.log(`release: ${JSON.stringify(release)}`);
		const ranAgain = Object.fromEntries(
			Object.entries(calls).map(([name, n]) => [
				name,
				n - before[name as keyof typeof calls],
			]),
		);
		console.log(`calls during resume: ${JSON.stringify(ranAgain)}`);
	},
};

const order = scenario === "all" ? ["ok", "error", "resume"] : [scenario];
for (const name of order) {
	const run = scenarios[name];
	if (!run) {
		console.error(`unknown scenario "${name}": use ok, error, resume or all`);
		const proc = (globalThis as { process?: { exitCode?: number } }).process;
		if (proc) proc.exitCode = 1;
		break;
	}
	await run();
}
