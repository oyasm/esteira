/**
 * Smoke from the tarball: `npm pack` into a scratch directory, installs the .tgz into an empty project
 * (npm install --ignore-scripts, falling back to bun add) and runs one .mjs on Node >= 22 and on Bun that
 * imports the five entries and runs a pipe, a monitor and a durable engine over memoryStore. The types of the
 * five entries are then compiled with `skipLibCheck: false`. The scratch
 * directory is ESTEIRA_SMOKE_DIR or the system temporary directory. Layer: tooling (not shipped).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkConsumerTypes } from "./consumer-types";
import { packedEntry } from "./npm-pack";

const root = resolve(import.meta.dir, "..");
const base = process.env.ESTEIRA_SMOKE_DIR ?? tmpdir();
mkdirSync(base, { recursive: true });
const work = mkdtempSync(join(base, "esteira-tarball-"));

const ENTRIES = [
	"@esteira/core",
	"@esteira/core/observe",
	"@esteira/core/spec",
	"@esteira/core/durable",
	"@esteira/core/testing",
];

const SMOKE = `
import assert from "node:assert/strict";
import { pipe, codec, failureOf, EsteiraError } from "@esteira/core";
import { monitor, renderTree } from "@esteira/core/observe";
import { validateSpec } from "@esteira/core/spec";
import { createEngine } from "@esteira/core/durable";
import { memoryStore, manualClock } from "@esteira/core/testing";

assert.deepEqual(Object.keys(await import("@esteira/core")).sort(), ["EsteiraError", "codec", "failureOf", "pipe"]);
assert.equal(typeof codec, "function");
assert.equal(typeof failureOf, "function");
assert.equal(typeof EsteiraError, "function");
assert.equal(typeof manualClock().now(), "number");
const sum = pipe("sum")({ a: (s) => s.input + 1 }, { b: (s) => s.a * 2 });
const watch = monitor();
assert.equal(await sum.run(1, { observers: [watch], runId: "r1" }), 4);
assert.equal(watch.get("r1")?.status, "ok");
assert.match(renderTree(sum.describe(), watch.get("r1")), /sum/);
assert.deepEqual(validateSpec({ name: "j", stages: [{ a: { use: "f" } }] }, { functions: {} }).map((i) => i.code), ["unknown_function"]);
const approve = pipe("approve")({ ask: { wait: {} } }, { done: (s) => s.ask });
const engine = createEngine({ pipes: { approve, sum }, store: memoryStore() });
const waiting = await engine.start("approve", 0, { runId: "d1" });
assert.equal(waiting.status, "suspended");
const answered = await engine.signal({ token: waiting.waits[0].token }, "yes");
assert.equal(answered.output, "yes");
console.log("ok " + (typeof Bun === "undefined" ? "node " + process.versions.node : "bun " + Bun.version));
`;

function exec(
	cmd: string[],
	cwd: string,
): { ok: boolean; out: string; stdout: string } {
	const result = Bun.spawnSync(cmd, { cwd, stderr: "pipe" });
	const stdout = result.stdout.toString();
	return {
		ok: result.exitCode === 0,
		out: `${stdout}${result.stderr.toString()}`.trim(),
		stdout,
	};
}

/** The stdout of a command that must succeed: for output that is parsed (npm warns on stderr). */
function mustStdout(cmd: string[], cwd: string): string {
	const result = exec(cmd, cwd);
	if (!result.ok) throw new Error(`${cmd.join(" ")} failed:\n${result.out}`);
	return result.stdout;
}

function must(cmd: string[], cwd: string): string {
	const result = exec(cmd, cwd);
	if (!result.ok) throw new Error(`${cmd.join(" ")} failed:\n${result.out}`);
	return result.out;
}

try {
	must(["bun", "run", "build"], root);
	const packDir = join(work, "pack");
	mkdirSync(packDir);
	const packed = packedEntry<{ filename: string }>(
		mustStdout(["npm", "pack", "--json", "--pack-destination", packDir], root),
	);
	const tarball = join(packDir, packed.filename);

	const project = join(work, "project");
	mkdirSync(project);
	writeFileSync(
		join(project, "package.json"),
		JSON.stringify({
			name: "esteira-tarball-smoke",
			private: true,
			type: "module",
		}),
	);
	const installed = exec(
		["npm", "install", tarball, "--ignore-scripts", "--no-audit", "--no-fund"],
		project,
	);
	if (!installed.ok) {
		console.warn(`npm install failed, trying bun add:\n${installed.out}`);
		must(["bun", "add", tarball], project);
	}
	writeFileSync(join(project, "smoke.mjs"), SMOKE);

	const node = must(["node", "-p", "process.versions.node"], project);
	if (Number(node.split(".")[0]) < 22)
		throw new Error(`Node >= 22 needed, found ${node}`);
	console.log(must(["node", "smoke.mjs"], project));
	console.log(must(["bun", "smoke.mjs"], project));
	checkConsumerTypes(project, ENTRIES);
	console.log("tarball-smoke: ok");
} finally {
	rmSync(work, { recursive: true, force: true });
}
