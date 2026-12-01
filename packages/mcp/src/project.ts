/**
 * The project tools as functions: each one writes the arguments of an esteira command with --json, runs it
 * through a RunCli and reads the JSON document the CLI printed. Paths are kept inside the project directory
 * (or the session directory, where the snapshot of every run is saved); values that may be large are cut.
 * This is no sandbox: the modules the CLI imports are code of the project and do what they want. Layer: mcp
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord } from "@esteira/ui-model";
import type { CliResult, RunCli } from "./child";

/** What the project tools need: the directory of the project and how to run the CLI in it. */
export interface ProjectOptions {
	/** The directory of the project; targets, registries and snapshots must be inside it. */
	readonly cwd: string;
	/** Runs the esteira CLI (childCli gives one that runs it in a child process). */
	readonly runCli: RunCli;
}

export type Target = { target: string; pipe?: string; registry?: string };
export type RunInput = Target & {
	input?: unknown;
	parent?: unknown;
	runId?: string;
	capture?: boolean;
};
export type ResumeInput = Target & {
	snapshot: string;
	rerun?: readonly string[];
	signals?: Readonly<Record<string, unknown>>;
};
export type SnapshotInput = Partial<Target> & {
	snapshot: string;
	state?: boolean;
};
export type Answer = Record<string, unknown>;

/** The project tools; close removes the session directory. */
export interface Project {
	list(input: Target): Promise<Answer>;
	run(input: RunInput): Promise<Answer>;
	resume(input: ResumeInput): Promise<Answer>;
	snapshot(input: SnapshotInput): Promise<Answer>;
	close(): void;
}

/** Bytes of JSON a value of an answer may take before it is cut. */
export const MAX_VALUE_BYTES = 64 * 1024;
const HEAD_CHARS = 2000;

/** The value as it is, or what stands for it when its JSON is too large. */
export function limited(value: unknown): unknown {
	const text = JSON.stringify(value);
	if (text === undefined || text.length <= MAX_VALUE_BYTES) return value;
	return {
		truncated: true,
		bytes: text.length,
		head: text.slice(0, HEAD_CHARS),
	};
}

const inside = (root: string, path: string): boolean => {
	const rest = relative(root, path);
	return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

/** The JSON document a command printed. @throws Error with what the CLI said when it printed none. */
function documentOf(result: CliResult): unknown {
	try {
		return JSON.parse(result.out);
	} catch {
		const said = [result.err, result.out, result.logs].find((text) => text);
		throw new Error(said ?? `esteira exited with code ${result.code}`);
	}
}

function recordOf(result: CliResult): Answer {
	const document = documentOf(result);
	if (!isRecord(document)) throw new Error("esteira printed no JSON object");
	return document;
}

/** The answer with its large values cut, and the logs of the project when there are any. */
function answer(document: Answer, logs: string): Answer {
	const cut = Object.fromEntries(
		Object.entries(document).map(([key, value]) => [key, limited(value)]),
	);
	return logs === "" ? cut : { ...cut, logs: limited(logs) };
}

const flag = (name: string, value: string | undefined): string[] =>
	value === undefined ? [] : [`--${name}=${value}`];
const json = (name: string, value: unknown): string[] =>
	value === undefined ? [] : [`--${name}=${JSON.stringify(value)}`];

/**
 * The project tools over a directory and a RunCli.
 * @throws Error (from each tool) when a path leaves the project or the CLI answers no JSON.
 */
export function createProject(options: ProjectOptions): Project {
	const root = realpathSync(options.cwd);
	let session: string | undefined;
	const sessionDir = (): string => {
		session ??= mkdtempSync(join(realpathSync(tmpdir()), "esteira-mcp-"));
		return session;
	};

	/** The real, absolute path of a file the tool was given, refused when it leaves the project. */
	const confined = (path: string, what: string): string => {
		const absolute = resolve(root, path);
		const real = existsSync(absolute) ? realpathSync(absolute) : absolute;
		if (inside(root, real) || (session !== undefined && inside(session, real)))
			return real;
		throw new Error(`${what} must be inside the project directory: ${path}`);
	};
	const source = (input: Partial<Target>): string[] => [
		...flag("pipe", input.pipe),
		...flag(
			"registry",
			input.registry === undefined
				? undefined
				: confined(input.registry, "registry"),
		),
	];
	const call = async (argv: string[]): Promise<Answer> => {
		const result = await options.runCli(argv);
		return answer(recordOf(result), result.logs);
	};

	return {
		async list(input) {
			const result = await options.runCli([
				"list",
				confined(input.target, "target"),
				"--json",
				...source({ registry: input.registry }),
			]);
			return answer({ pipes: documentOf(result) }, result.logs);
		},
		run(input) {
			const runId = input.runId ?? `mcp-${randomUUID().slice(0, 8)}`;
			const file = `${runId.replace(/[^\w.-]/g, "_")}.json`;
			return call([
				"run",
				confined(input.target, "target"),
				"--json",
				...source(input),
				...flag("run-id", runId),
				...flag("save", join(sessionDir(), file)),
				...json("input", input.input),
				...json("parent", input.parent),
				...(input.capture ? ["--capture"] : []),
			]);
		},
		resume(input) {
			const snapshot = confined(input.snapshot, "snapshot");
			return call([
				"resume",
				confined(input.target, "target"),
				"--json",
				...source(input),
				...flag("snapshot", snapshot),
				...flag("save", join(sessionDir(), basename(snapshot))),
				...(input.rerun ?? []).flatMap((path) => flag("rerun", path)),
				...Object.entries(input.signals ?? {}).map(
					([path, payload]) => `--signal=${path}=${JSON.stringify(payload)}`,
				),
			]);
		},
		async snapshot(input) {
			const file = confined(input.snapshot, "snapshot");
			const facts = await call([
				"snapshot",
				file,
				"--json",
				...(input.state ? ["--state"] : []),
			]);
			if (input.target === undefined) return facts;
			// --json answers before the pipe is loaded: the tree over the pipe comes from the text form.
			const drawn = await options.runCli([
				"snapshot",
				file,
				confined(input.target, "target"),
				...source(input),
			]);
			if (drawn.code !== 0) throw new Error(drawn.err || drawn.out);
			return { ...facts, text: limited(drawn.out) };
		},
		close() {
			if (session !== undefined)
				rmSync(session, { recursive: true, force: true });
			session = undefined;
		},
	};
}
