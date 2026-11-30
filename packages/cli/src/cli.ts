/**
 * The command line: parses argv (node:util parseArgs), dispatches to a command and turns what escapes into
 * an exit code: 2 for a mistake in the command line, 1 for an invalid spec or a failed run. Layer: cli
 */
import { parseArgs } from "node:util";
import * as commands from "./commands";
import { formatError } from "./format";
import { type Io, UsageError } from "./io";

/** The help text. */
export const USAGE = `esteira: see, run and debug esteira pipes

usage: esteira <command> [options]

  list <module|spec.json>                  the pipes a module exports (or a spec builds)
  tree <module|spec.json>                  the structure as a text tree (every pipe without --pipe)
  mermaid <module|spec.json>               the Mermaid diagram: the code, or --out, --link, --open
  run <module|spec.json>                   runs a pipe and draws how it went
  resume <module|spec.json> --snapshot f   resumes a snapshot and draws how it went
  snapshot <file> [module|spec.json]       what a snapshot holds; its tree when the pipe is given
  validate <spec.json>                     every issue of a JSON spec
  json <module|spec.json>                  the JSON spec of a pipe (pipe.toJSON), naming registered functions

choosing the pipe
  --pipe <name>          export name or pipe name (needed when a module exports several)
  --registry <module>    for a spec.json: the module that exports its registry; without it a spec can be
                         drawn (functions are stubs) but not run, and names are not checked

drawing (mermaid, run, resume, snapshot)
  --mermaid              print the Mermaid code (run, resume and snapshot paint the status of each node)
  --link                 print a mermaid.live link (the diagram travels in the URL fragment)
  --open                 write an HTML page to the temp dir and open it in the browser
  --out <file>           write the diagram: .html (page), .md (fenced) or the plain code

running (run, resume)
  --input <json|@file>   the input of the run (run)
  --parent <json|@file>  the parent state, for a pipe that declares one
  --run-id <id>          the run id (run; default cli-<time>)
  --watch                redraw the tree live while it runs (terminal only)
  --events               print every event as a JSON line
  --capture              put inputs and outputs in the events (with --events)
  --save <file>          write the last snapshot (failed or suspended runs resume from it)
  --no-output            do not print the output of a run that finished
  --stack                print the stack of the error
  --snapshot <file>      the snapshot to resume (resume)
  --rerun <path>         run this path again although the snapshot holds it (repeatable)
  --signal <path=json>   answer a wait, by path or token; path=@file reads a file (repeatable)

snapshot
  --state                print the state the snapshot holds

json
  --registry <module>    the registry whose functions, codecs and retry conditions are written by name
                         (default: the registry export of the module, when it has one)
  --out <file>           write the spec to a file
  --strict               exit 1 when a node is left opaque (a spec pipe.fromJSON refuses)

The module is imported, so its top-level code runs; export the pipes and keep side effects out of it.
Exit codes: 0 ok (a suspended run too), 1 a failed run or an invalid spec, 2 a mistake in the command line.
`;

const options = {
	pipe: { type: "string" },
	registry: { type: "string" },
	mermaid: { type: "boolean" },
	link: { type: "boolean" },
	open: { type: "boolean" },
	out: { type: "string", short: "o" },
	input: { type: "string", short: "i" },
	parent: { type: "string" },
	"run-id": { type: "string" },
	watch: { type: "boolean", short: "w" },
	events: { type: "boolean" },
	capture: { type: "boolean" },
	save: { type: "string" },
	"no-output": { type: "boolean" },
	stack: { type: "boolean" },
	snapshot: { type: "string" },
	rerun: { type: "string", multiple: true },
	signal: { type: "string", multiple: true },
	state: { type: "boolean" },
	strict: { type: "boolean" },
	help: { type: "boolean", short: "h" },
} as const;

type Values = ReturnType<typeof parse>["values"];

const parse = (args: string[]) =>
	parseArgs({ args, options, allowPositionals: true, strict: true });

/** The flags each command accepts, besides --help. */
const ACCEPTS: Record<string, readonly (keyof typeof options)[]> = {
	list: ["registry"],
	tree: ["pipe", "registry"],
	mermaid: ["pipe", "registry", "mermaid", "link", "open", "out"],
	run: [
		"pipe",
		"registry",
		"mermaid",
		"link",
		"open",
		"out",
		"input",
		"parent",
		"run-id",
		"watch",
		"events",
		"capture",
		"save",
		"no-output",
		"stack",
	],
	resume: [
		"pipe",
		"registry",
		"mermaid",
		"link",
		"open",
		"out",
		"parent",
		"watch",
		"events",
		"capture",
		"save",
		"no-output",
		"stack",
		"snapshot",
		"rerun",
		"signal",
	],
	snapshot: ["pipe", "registry", "mermaid", "link", "open", "out", "state"],
	validate: ["registry"],
	json: ["pipe", "registry", "out", "strict"],
};

function positionals(
	command: string,
	given: string[],
	min: number,
	max: number,
): string[] {
	if (given.length < min || given.length > max) {
		const what = min === max ? `${min}` : `${min} to ${max}`;
		throw new UsageError(
			`${command} takes ${what} argument${max === 1 ? "" : "s"}, got ${given.length}`,
		);
	}
	return given;
}

function draw(v: Values) {
	return { mermaid: v.mermaid, link: v.link, open: v.open, out: v.out };
}

async function dispatch(
	io: Io,
	command: string,
	rest: string[],
	v: Values,
): Promise<number> {
	const accepted = ACCEPTS[command];
	if (!accepted) throw new UsageError(`unknown command "${command}"`);
	for (const key of Object.keys(v))
		if (key !== "help" && !accepted.includes(key as keyof typeof options))
			throw new UsageError(`${command} does not take --${key}`);

	switch (command) {
		case "list": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.list(io, { target, registry: v.registry });
		}
		case "tree": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.tree(io, { target, registry: v.registry, pipe: v.pipe });
		}
		case "mermaid": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.mermaid(
				io,
				{ target, registry: v.registry, pipe: v.pipe },
				draw(v),
			);
		}
		case "run":
		case "resume": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			const flags = {
				...draw(v),
				input: v.input,
				parent: v.parent,
				runId: v["run-id"],
				watch: v.watch,
				events: v.events,
				capture: v.capture,
				save: v.save,
				output: v["no-output"] ? false : undefined,
				stack: v.stack,
				snapshot: v.snapshot,
				rerun: v.rerun,
				signal: v.signal,
			};
			const source = { target, registry: v.registry, pipe: v.pipe };
			return command === "run"
				? commands.run(io, source, flags)
				: commands.resume(io, source, flags);
		}
		case "snapshot": {
			const [file, target] = positionals(command, rest, 1, 2) as [
				string,
				string | undefined,
			];
			return commands.inspect(
				io,
				file,
				{ target, registry: v.registry, pipe: v.pipe },
				{ ...draw(v), state: v.state },
			);
		}
		case "json": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.json(
				io,
				{ target, registry: v.registry, pipe: v.pipe },
				{ out: v.out, strict: v.strict },
			);
		}
		default: {
			const [file] = positionals(command, rest, 1, 1) as [string];
			return commands.validate(io, file, v.registry);
		}
	}
}

interface SpecIssueLike {
	pointer: string;
	code: string;
	message: string;
}

const invalidSpec = (e: unknown): SpecIssueLike[] | undefined => {
	const error = e as {
		name?: unknown;
		code?: unknown;
		details?: { issues?: unknown };
	} | null;
	return error?.name === "EsteiraError" &&
		error.code === "invalid-spec" &&
		Array.isArray(error.details?.issues)
		? (error.details.issues as SpecIssueLike[])
		: undefined;
};

/** Runs the command line (argv without the runtime and the script) and resolves the exit code. */
export async function cli(argv: readonly string[], io: Io): Promise<number> {
	try {
		const { values, positionals: given } = parse([...argv]);
		const [command, ...rest] = given;
		if (!command || command === "help") {
			io.out(USAGE);
			return command || values.help ? 0 : 2;
		}
		if (values.help) {
			io.out(USAGE);
			return 0;
		}
		return await dispatch(io, command, rest, values);
	} catch (error) {
		if (
			error instanceof UsageError ||
			(error as { code?: string })?.code?.startsWith?.("ERR_PARSE_ARGS")
		) {
			io.err(`esteira: ${(error as Error).message}`);
			io.err("run esteira --help for the commands and options");
			return 2;
		}
		const issues = invalidSpec(error);
		if (issues) {
			io.err("esteira: invalid spec");
			for (const issue of issues)
				io.err(`  ✗ ${issue.pointer || "/"}  ${issue.code}  ${issue.message}`);
			return 1;
		}
		for (const line of formatError(error, true)) io.err(line);
		return 1;
	}
}
