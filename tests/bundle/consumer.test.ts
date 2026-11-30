/**
 * Bundling guard: a consumer that imports the built package (dist/index.js, under "sideEffects": false) and
 * only declares and runs a pipe must still run once bundled. A bundler may drop every module whose exports
 * the consumer does not use, so nothing may be configured at import time; the bundle is executed, not just
 * inspected. Bundled with Bun.build and, when bunx can fetch it, with rolldown (the bundler of Vite).
 */
import { beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const tmp = join(import.meta.dir, ".tmp");
const consumer = join(tmp, "consumer.js");

/** Runs a command at the root; resolves its exit code and output. */
async function sh(cmd: string[], timeout = 120_000) {
	const proc = Bun.spawn(cmd, {
		cwd: root,
		stdout: "pipe",
		stderr: "pipe",
		timeout,
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, output: out + err };
}

beforeAll(async () => {
	const build = await sh(["bun", "run", "build"]);
	if (build.code !== 0) throw new Error(build.output);
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });
	await Bun.write(
		consumer,
		`import { pipe } from ${JSON.stringify(join(root, "dist/index.js"))};
const out = await pipe("x")({ a: () => 1 }).run(0);
console.log(JSON.stringify(out));
`,
	);
}, 180_000);

/** Executes a bundle with node and resolves what it printed. */
async function execute(bundle: string): Promise<string> {
	const run = await sh(["node", bundle]);
	expect(run.output).not.toContain("Error");
	expect(run.code).toBe(0);
	return run.output.trim();
}

test("a Bun.build bundle of the package runs a pipe", async () => {
	const result = await Bun.build({
		entrypoints: [consumer],
		outdir: join(tmp, "bun"),
		target: "node",
		format: "esm",
	});
	expect(result.success).toBe(true);
	const bundle = result.outputs[0]?.path ?? "";
	expect(await execute(bundle)).toBe("1");
});

test("a rolldown bundle of the package runs a pipe (skipped when bunx cannot fetch rolldown)", async () => {
	const out = join(tmp, "rolldown.mjs");
	const rolldown = await sh(
		["bunx", "rolldown", consumer, "--file", out, "--format", "esm"],
		180_000,
	);
	if (!(await Bun.file(out).exists())) {
		console.warn(`rolldown unavailable, skipped:\n${rolldown.output}`);
		return;
	}
	expect(rolldown.code).toBe(0);
	expect(await execute(out)).toBe("1");
}, 200_000);
