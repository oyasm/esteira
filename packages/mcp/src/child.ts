/**
 * The esteira CLI in a child process. The project tools import and run code of the project; in a child, an
 * edited module is imported fresh, a console.log of the project cannot corrupt the protocol on stdout, and a
 * process.exit or an endless loop ends the child, not the server. The child answers in one line marked with a
 * nonce; whatever else it printed comes back as logs. Layer: mcp
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { cli, type Io } from "@esteira/cli";
import { isRecord } from "@esteira/ui-model";

/** How a run of the CLI ended: its exit code, what it printed, and what the project printed around it. */
export type CliResult = {
	code: number;
	out: string;
	err: string;
	logs: string;
};

/** Runs the esteira CLI with these arguments and resolves how it ended; never rejects for a failing command. */
export type RunCli = (argv: readonly string[]) => Promise<CliResult>;

/** The environment variable that carries the nonce to the child. */
export const NONCE_ENV = "ESTEIRA_MCP_NONCE";
/** The argument that makes the executable answer as a child instead of serving. */
export const CHILD_COMMAND = "__cli";
const TIMED_OUT = 124;

/** The child side: runs the CLI over an Io kept in memory and gives the marked line to write. */
export async function answerCli(
	argv: readonly string[],
	nonce: string,
	cwd: string,
): Promise<string> {
	const out: string[] = [];
	const err: string[] = [];
	const io: Io = {
		out: (text) => out.push(text),
		err: (text) => err.push(text),
		raw: (text) => out.push(text),
		isTTY: false,
		cwd,
		tmpdir: tmpdir(),
		open: () => {},
	};
	let code = 1;
	try {
		code = await cli(argv, io);
	} catch (error) {
		err.push(error instanceof Error ? error.message : String(error));
	}
	const answer = { code, out: out.join("\n"), err: err.join("\n") };
	return `\n${nonce}${JSON.stringify(answer)}\n`;
}

/** The answer in what the child printed: the last line that starts with the nonce; the rest is logs. */
function readAnswer(
	stdout: string,
	stderr: string,
	nonce: string,
): CliResult | undefined {
	const lines = stdout.split("\n");
	const at = lines.findLastIndex((line) => line.startsWith(nonce));
	if (at < 0) return undefined;
	const answer: unknown = JSON.parse((lines[at] ?? "").slice(nonce.length));
	if (!isRecord(answer)) return undefined;
	const { code, out, err } = answer;
	if (
		typeof code !== "number" ||
		typeof out !== "string" ||
		typeof err !== "string"
	)
		return undefined;
	lines.splice(at, 1);
	const logs = [lines.join("\n").trim(), stderr.trim()]
		.filter((part) => part !== "")
		.join("\n");
	return { code, out, err, logs };
}

/** What childCli needs: the executable that answers CHILD_COMMAND, and where the child runs. */
export interface ChildOptions {
	/** The script the child runs (the esteira-mcp executable itself). */
	readonly entry: string;
	/** The working directory of the child: the project. */
	readonly cwd: string;
	/** Ms a command may take before the child is killed; 120000 by default. */
	readonly timeoutMs?: number;
}

/**
 * A RunCli that spawns the executable again as a child for each command, with the runtime of this process.
 * A child that runs out of time is killed and resolves with code 124.
 * @example
 * const server = createServer({ project: { cwd, runCli: childCli({ entry, cwd }) } });
 */
export function childCli(options: ChildOptions): RunCli {
	const timeoutMs = options.timeoutMs ?? 120_000;
	return (argv) =>
		new Promise((done, fail) => {
			const nonce = randomUUID();
			const child = spawn(
				process.execPath,
				[options.entry, CHILD_COMMAND, ...argv],
				{
					cwd: options.cwd,
					env: { ...process.env, [NONCE_ENV]: nonce },
					stdio: ["ignore", "pipe", "pipe"],
				},
			);
			let stdout = "";
			let stderr = "";
			let timedOut = false;
			child.stdout.setEncoding("utf8").on("data", (text: string) => {
				stdout += text;
			});
			child.stderr.setEncoding("utf8").on("data", (text: string) => {
				stderr += text;
			});
			const timer = setTimeout(() => {
				timedOut = true;
				child.kill("SIGKILL");
			}, timeoutMs);
			child.on("error", (error) => {
				clearTimeout(timer);
				fail(error);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				const logs = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
				if (timedOut)
					return done({
						code: TIMED_OUT,
						out: "",
						err: `timed out after ${timeoutMs} ms`,
						logs,
					});
				done(
					readAnswer(stdout, stderr, nonce) ?? {
						code: code ?? 1,
						out: "",
						err: "the command ended without an answer",
						logs,
					},
				);
			});
		});
}
