import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { type CliResult, childCli } from "./child";
import { createProject, limited, MAX_VALUE_BYTES } from "./project";

const cwd = import.meta.dir;
const fixtures = join(cwd, "fixtures.ts");

/** A RunCli that records the arguments and answers a fixed document. */
function recorder(out: unknown = { status: "ok" }, logs = "") {
	const calls: string[][] = [];
	const runCli = async (argv: readonly string[]): Promise<CliResult> => {
		calls.push([...argv]);
		return { code: 0, out: JSON.stringify(out), err: "", logs };
	};
	return { calls, project: createProject({ cwd, runCli }) };
}

describe("the arguments of each command", () => {
	test("list", async () => {
		const { calls, project } = recorder([{ name: "a" }]);
		expect(
			await project.list({ target: "fixtures.ts", registry: "fixtures.ts" }),
		).toEqual({ pipes: [{ name: "a" }] });
		expect(calls).toEqual([
			["list", fixtures, "--json", `--registry=${fixtures}`],
		]);
	});

	test("run saves the snapshot in the session directory and writes values with =", async () => {
		const { calls, project } = recorder();
		await project.run({
			target: "fixtures.ts",
			pipe: "totals",
			input: [-1, 2],
			parent: { tenant: "t" },
			runId: "r/1",
			capture: true,
		});
		const [argv] = calls;
		const save = argv?.find((arg) => arg.startsWith("--save="))?.slice(7) ?? "";
		expect(argv).toEqual([
			"run",
			fixtures,
			"--json",
			"--pipe=totals",
			"--run-id=r/1",
			`--save=${save}`,
			"--input=[-1,2]",
			'--parent={"tenant":"t"}',
			"--capture",
		]);
		expect(save.endsWith("r_1.json")).toBe(true);
		expect(existsSync(dirname(save))).toBe(true);
		project.close();
		expect(existsSync(dirname(save))).toBe(false);
	});

	test("resume passes the snapshot, the paths to rerun and the signals", async () => {
		const { calls, project } = recorder();
		await project.resume({
			target: "fixtures.ts",
			snapshot: "fixtures.ts",
			rerun: ["a", "b/c"],
			signals: { approval: { approved: true } },
		});
		const [argv] = calls;
		expect(argv?.slice(0, 4)).toEqual([
			"resume",
			fixtures,
			"--json",
			`--snapshot=${fixtures}`,
		]);
		expect(argv?.slice(5)).toEqual([
			"--rerun=a",
			"--rerun=b/c",
			'--signal=approval={"approved":true}',
		]);
		project.close();
	});

	test("snapshot asks for the facts, and for the text over the pipe when a target is given", async () => {
		const { calls, project } = recorder({ status: "suspended" });
		expect(
			await project.snapshot({ snapshot: "fixtures.ts", state: true }),
		).toEqual({ status: "suspended" });
		expect(calls).toEqual([["snapshot", fixtures, "--json", "--state"]]);
		const drawn = await project.snapshot({
			snapshot: "fixtures.ts",
			target: "fixtures.ts",
			pipe: "approval",
		});
		expect(calls[2]).toEqual([
			"snapshot",
			fixtures,
			fixtures,
			"--pipe=approval",
		]);
		expect(drawn.text).toBe('{"status":"suspended"}');
	});
});

describe("what a tool refuses and cuts", () => {
	test("a path outside the project", () => {
		const { calls, project } = recorder();
		expect(() => project.run({ target: "../../../etc/hosts" })).toThrow(
			"target must be inside the project directory",
		);
		expect(
			project.list({ target: "fixtures.ts", registry: "/tmp/r.ts" }),
		).rejects.toThrow("registry must be inside the project directory");
		expect(calls).toEqual([]);
	});

	test("a command that printed no JSON is an error with what the CLI said", () => {
		const project = createProject({
			cwd,
			runCli: async () => ({ code: 2, out: "", err: "no such pipe", logs: "" }),
		});
		expect(project.list({ target: "fixtures.ts" })).rejects.toThrow(
			"no such pipe",
		);
	});

	test("a large value is cut; the logs of the project are added", async () => {
		const big = "x".repeat(MAX_VALUE_BYTES);
		expect(limited("small")).toBe("small");
		expect(limited(big)).toEqual({
			truncated: true,
			bytes: MAX_VALUE_BYTES + 2,
			head: expect.any(String),
		});
		const { project } = recorder({ status: "ok", output: big }, "hello");
		expect(await project.run({ target: "fixtures.ts" })).toMatchObject({
			status: "ok",
			output: { truncated: true },
			logs: "hello",
		});
		project.close();
	});
});

describe("over the real CLI, in a child", () => {
	const project = createProject({
		cwd,
		runCli: childCli({ entry: join(cwd, "main.ts"), cwd }),
	});
	afterAll(() => project.close());

	test("lists the pipes of a module", async () => {
		const listed = await project.list({ target: "fixtures.ts" });
		expect(listed.pipes).toEqual([
			{ key: "approval", name: "approval", mode: "async", stages: 3 },
			{ key: "totals", name: "totals", mode: "sync", stages: 2 },
		]);
		expect(listed.logs).toContain("fixtures loaded");
	});

	test("runs to a wait, resumes with a signal and reads the snapshots", async () => {
		const run = await project.run({
			target: "fixtures.ts",
			pipe: "approval",
			input: { amount: 7 },
			runId: "approve-1",
		});
		expect(run).toMatchObject({
			status: "suspended",
			runId: "approve-1",
			waits: [{ path: "approval", data: { amount: 7 } }],
		});
		const saved = String(run.snapshot);
		expect(existsSync(saved)).toBe(true);

		const facts = await project.snapshot({
			snapshot: saved,
			target: "fixtures.ts",
			pipe: "approval",
		});
		expect(facts).toMatchObject({
			pipe: "approval",
			status: "suspended",
			at: "approval",
		});
		expect(String(facts.text)).toContain("order");

		const resumed = await project.resume({
			target: "fixtures.ts",
			pipe: "approval",
			snapshot: saved,
			signals: { approval: { approved: true } },
		});
		expect(resumed).toMatchObject({ status: "ok", output: "refunded" });
	});

	test("a run that fails is an answer with the error, not a thrown one", async () => {
		const failed = await project.run({
			target: "fixtures.ts",
			pipe: "totals",
			input: "not a list",
		});
		expect(failed).toMatchObject({
			status: "error",
			error: { name: "TypeError" },
		});
	});
});
