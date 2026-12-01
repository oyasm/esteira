import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerCli, childCli } from "./child";

const entry = join(import.meta.dir, "main.ts");
const fixtures = join(import.meta.dir, "fixtures.ts");
let dir: string;
beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "esteira-mcp-child-"));
	await writeFile(
		join(dir, "hangs.mjs"),
		"setInterval(() => {}, 1000);\nawait new Promise(() => {});\n",
	);
	await writeFile(join(dir, "exits.mjs"), "process.exit(3);\n");
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("answerCli", () => {
	test("answers one line marked with the nonce: the exit code and what the CLI printed", async () => {
		const line = await answerCli(["list", "missing.ts"], "N-", import.meta.dir);
		expect(line.startsWith("\nN-")).toBe(true);
		const answer = JSON.parse(line.trim().slice(2));
		expect(answer.code).not.toBe(0);
		expect(answer.out).toBe("");
		expect(answer.err).not.toBe("");
	});
});

describe("childCli", () => {
	const run = childCli({ entry, cwd: import.meta.dir });

	test("runs a command in a child; what the project prints comes back as logs", async () => {
		const result = await run(["list", fixtures, "--json"]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out).map((p: { name: string }) => p.name)).toEqual(
			["approval", "totals"],
		);
		expect(result.logs).toContain("fixtures loaded");
	});

	test("a failing command resolves with its code and message", async () => {
		const result = await run(["list", "missing.ts", "--json"]);
		expect(result.code).not.toBe(0);
		expect(result.err).not.toBe("");
	});

	test("a child that runs out of time is killed", async () => {
		const quick = childCli({ entry, cwd: dir, timeoutMs: 400 });
		const result = await quick(["list", join(dir, "hangs.mjs")]);
		expect(result).toMatchObject({
			code: 124,
			err: "timed out after 400 ms",
		});
	});

	test("a project that exits the process ends the child, not the caller", async () => {
		const result = await run(["list", join(dir, "exits.mjs")]);
		expect(result).toMatchObject({
			code: 3,
			err: "the command ended without an answer",
		});
	});
});
