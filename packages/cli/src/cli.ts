/**
 * The command line: parses argv (node:util parseArgs, from the command table), finds the language and the
 * mode, dispatches to a command and turns what escapes into an exit code: 2 for a mistake in the command
 * line (with "did you mean"), 1 for an invalid spec or a failed run. A bare `esteira` in an interactive
 * terminal opens the home screen. Layer: cli
 */
import { parseArgs } from "node:util";
import * as commands from "./commands";
import {
	accepts,
	COMMANDS,
	type Command,
	FLAGS,
	isCommand,
	PARSE_OPTIONS,
	takers,
} from "./commands-table";
import { completion, SHELLS, type Shell } from "./completion";
import { help } from "./help";
import { detectLocale, en, LOCALES, type Locale } from "./i18n";
import { type Io, UsageError } from "./io";
import { isJSON, loadTarget } from "./load";
import { resolveMode } from "./mode";
import { inputFiles, pipeFiles } from "./scan";
import { Session } from "./session";
import { suggest } from "./suggest";
import { banner, painter } from "./ui/theme";

/** The help text (English, plain). */
export const USAGE: string = help(en, painter(0));

type Values = ReturnType<typeof parse>["values"];

const parse = (args: string[]) =>
	parseArgs({
		args,
		options: PARSE_OPTIONS,
		allowPositionals: true,
		strict: true,
	});

function positionals(
	command: string,
	given: string[],
	min: number,
	max: number,
): string[] {
	if (given.length < min || given.length > max)
		throw new UsageError((m) =>
			m.takesArgs(
				command,
				min === max ? `${min}` : m.argRange(min, max),
				max,
				given.length,
			),
		);
	return given;
}

function draw(v: Values) {
	return { mermaid: v.mermaid, link: v.link, open: v.open, out: v.out };
}

async function dispatch(
	s: Session,
	command: string,
	rest: string[],
	v: Values,
): Promise<number> {
	if (!isCommand(command))
		throw new UsageError(
			(m) => m.unknownCommand(command),
			suggest(command, Object.keys(COMMANDS)),
		);
	for (const key of Object.keys(v))
		if (!accepts(command, key)) {
			const others = takers(key).join(", ");
			throw new UsageError((m) =>
				others
					? `${m.doesNotTake(command, key)} (${m.takenBy(others)})`
					: m.doesNotTake(command, key),
			);
		}
	if (v.help) {
		s.io.out(help(s.m, s.paint, { command, columns: s.columns }));
		return 0;
	}

	switch (command) {
		case "list": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.list(s, { target, registry: v.registry });
		}
		case "tree": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.tree(s, { target, registry: v.registry, pipe: v.pipe });
		}
		case "mermaid": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.mermaid(
				s,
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
				? commands.run(s, source, flags)
				: commands.resume(s, source, flags);
		}
		case "snapshot": {
			const [file, target] = positionals(command, rest, 1, 2) as [
				string,
				string | undefined,
			];
			return commands.inspect(
				s,
				file,
				{ target, registry: v.registry, pipe: v.pipe },
				{ ...draw(v), state: v.state },
			);
		}
		case "json": {
			const [target] = positionals(command, rest, 1, 1) as [string];
			return commands.json(
				s,
				{ target, registry: v.registry, pipe: v.pipe },
				{ out: v.out, strict: v.strict },
			);
		}
		case "completion": {
			const [shell] = positionals(command, rest, 1, 1) as [string];
			if (!SHELLS.includes(shell as Shell))
				throw new UsageError(
					(m) => m.completionShell(shell),
					suggest(shell, SHELLS),
				);
			s.io.raw(completion(shell as Shell, s.m));
			return 0;
		}
		default: {
			const [file] = positionals(command, rest, 1, 1) as [string];
			return commands.validate(s, file, v.registry);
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

/** The flags read before parsing, so a mistake in the command line is told in the right language. */
function early(argv: readonly string[]): {
	lang?: string;
	plain: boolean;
	json: boolean;
} {
	let lang: string | undefined;
	argv.forEach((arg, i) => {
		if (arg === "--lang") lang = argv[i + 1];
		else if (arg.startsWith("--lang=")) lang = arg.slice(7);
	});
	return {
		lang,
		plain: argv.includes("--plain"),
		json: argv.includes("--json"),
	};
}

/** A parseArgs error in the CLI's words: the unknown flag, with the closest one. */
function parseError(error: { code?: string; message: string }): UsageError {
	const flag = /'(-{1,2}[^']+)'/.exec(error.message)?.[1];
	if (error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && flag) {
		const near = suggest(flag.replace(/^-+/, ""), Object.keys(FLAGS));
		return new UsageError(
			(m) => m.unknownFlag(flag),
			near ? `--${near}` : undefined,
		);
	}
	return new UsageError(() => error.message);
}

/** The session of a command line: the language and the mode, from the flags and the Io. */
function session(
	io: Io,
	flags: { lang?: string; plain?: boolean; json?: boolean; events?: boolean },
): Session {
	const locale: Locale = detectLocale(flags.lang, io.env ?? {}, io.locale);
	const { mode, level } = resolveMode(io, flags);
	return new Session(io, locale, mode, level, flags.json === true);
}

/** Runs the command line (argv without the runtime and the script) and resolves the exit code. */
export async function cli(argv: readonly string[], io: Io): Promise<number> {
	let s = session(io, early(argv));
	try {
		let parsed: ReturnType<typeof parse>;
		try {
			parsed = parse([...argv]);
		} catch (error) {
			const e = error as { code?: string; message: string };
			throw e?.code?.startsWith?.("ERR_PARSE_ARGS") ? parseError(e) : error;
		}
		const { values, positionals: given } = parsed;
		const lang = values.lang;
		if (lang !== undefined && !/^(en|pt)([_.@-]|$)/i.test(lang))
			throw new UsageError((m) => m.badLang(lang), suggest(lang, LOCALES));
		s = session(io, values);
		const [command, ...rest] = given;
		if (command === "__complete") return await complete(s, rest);
		if (!command || command === "help") {
			if (!command && !values.help && s.mode === "rich") return await home(s);
			io.out(s.classic ? USAGE : help(s.m, s.paint, { columns: s.columns }));
			return command || values.help ? 0 : 2;
		}
		return await dispatch(s, command, rest, values);
	} catch (error) {
		return report(s, error);
	}
}

/** Prints what escaped a command and gives its exit code. */
function report(s: Session, error: unknown): number {
	const { io, m, paint: p } = s;
	const plain = s.mode === "plain";
	if (error instanceof UsageError) {
		io.err(
			plain
				? `esteira: ${error.say(m)}`
				: `${p.bold(p.tone("error", "✗ esteira:"))} ${error.say(m)}`,
		);
		if (error.suggestion) {
			const what = `"${error.suggestion}"`;
			io.err(
				plain
					? `  ${m.didYouMean(what)}`
					: `  ${p.tone("info", "➜")} ${m.didYouMean(p.bold(p.tone("ok", what)))}`,
			);
		}
		if (error.hint && !plain)
			io.err(`  ${p.tone("info", `${m.hint}:`)} ${m.hints[error.hint]}`);
		io.err(plain ? m.seeHelp : p.dim(m.seeHelp));
		return 2;
	}
	const issues = invalidSpec(error);
	if (issues) {
		io.err(
			plain
				? `esteira: ${m.invalidSpec}`
				: p.bold(p.tone("error", `✗ esteira: ${m.invalidSpec}`)),
		);
		for (const issue of issues)
			io.err(
				plain
					? `  ✗ ${issue.pointer || "/"}  ${issue.code}  ${issue.message}`
					: `  ${p.tone("error", "✗")} ${p.bold(issue.pointer || "/")}  ${p.tone("warn", issue.code)}  ${issue.message}`,
			);
		return 1;
	}
	for (const line of s.error(error, true)) io.err(line);
	return 1;
}

/** The hidden completer of the shell scripts: "pipes <target>" prints the pipe names, one per line. */
async function complete(s: Session, rest: string[]): Promise<number> {
	const [what, target] = rest;
	if (what !== "pipes" || !target) return 0;
	try {
		const loaded = await loadTarget(s.io.cwd, target);
		for (const key of loaded.pipes.keys()) s.io.out(key);
	} catch {
		// nothing to complete
	}
	return 0;
}

const shellQuote = (text: string) =>
	/^[\w./@:=-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

/** The home screen of a bare `esteira`: the banner, then a module, a pipe and what to do with it. */
async function home(s: Session): Promise<number> {
	const { io, m, paint: p } = s;
	const ui = await s.rich();
	if (!ui) return 2;
	io.out(`${banner(p, m.tagline).join("\n")}\n`);
	const files = await pipeFiles(io.cwd);
	if (files.length === 0) {
		// Nothing here looks like it holds pipes: ask for a path instead of giving up.
		io.out(p.dim(m.noTargets));
		const typed = await ui.prompt(m.typeTarget, {
			text: true,
			allowEmpty: true,
		});
		if (typed === undefined || typed.empty) return 0;
		files.push(String(typed.value));
	}
	const choices = files.map((f) => ({
		value: f,
		label: f,
		hint: isJSON(f) ? "spec" : undefined,
	}));
	let target: string | undefined;
	let loaded: Awaited<ReturnType<typeof loadTarget>> | undefined;
	// A file that looked like it holds pipes but exports none (or fails to load): say so, drop it, ask again.
	for (;;) {
		if (choices.length === 0) {
			io.out(p.dim(m.noTargets));
			return 0;
		}
		target = await ui.select(m.pickTarget, choices);
		if (target === undefined) return 0;
		const picked = target;
		try {
			loaded = await loadTarget(io.cwd, picked);
		} catch (error) {
			for (const line of s.error(error)) io.err(line);
			loaded = undefined;
		}
		if (loaded && loaded.pipes.size > 0) break;
		if (loaded) io.out(p.tone("warn", `  ${m.exportsNoPipe(picked)}`));
		choices.splice(
			choices.findIndex((c) => c.value === picked),
			1,
		);
	}
	const pipe = await commands.choosePipe(s, loaded, undefined, target);
	const key = [...loaded.pipes].find(([, v]) => v === pipe)?.[0] ?? pipe.name;
	const actions: Command[] = loaded.stubbed
		? ["tree", "mermaid", "json"]
		: ["run", "tree", "mermaid", "json"];
	const action = await ui.select(
		m.pickAction,
		actions.map((a) => ({ value: a, label: a, hint: m.actions[a] })),
	);
	if (action === undefined) return 0;
	const argv = [action, target, "--pipe", key];
	if (action === "mermaid") argv.push("--open");
	if (action === "run") {
		// The JSON files next to the module are offered as inputs (@file); or type JSON, or @file, by hand.
		// Only the files that belong to this pipe (a folder or a name with its name), when there are any.
		const all = await inputFiles(io.cwd, target);
		const name = key.toLowerCase();
		const parts = (f: string) => f.toLowerCase().split("/");
		const inFolder = all.filter((f) => parts(f).slice(0, -1).includes(name));
		const mine =
			inFolder.length > 0
				? inFolder
				: all.filter((f) => (parts(f).at(-1) ?? "").startsWith(name));
		const files = mine.length > 0 ? mine : all;
		let input: string | undefined;
		if (files.length > 0) {
			const TYPE = "<type>";
			const picked = await ui.select(m.inputFor(key), [
				...files.map((f) => ({ value: f, label: f })),
				{ value: TYPE, label: m.typeInput },
			]);
			if (picked === undefined) return 0;
			if (picked !== TYPE) input = `@${picked}`;
		}
		if (input === undefined) {
			const typed = await ui.prompt(m.inputFor(key), {
				allowEmpty: true,
				text: true,
				check: (value) => {
					const text = String(value).trim();
					if (text.startsWith("@")) return undefined;
					try {
						JSON.parse(text);
						return undefined;
					} catch (error) {
						return (error as Error).message;
					}
				},
			});
			if (typed === undefined) return 0;
			if (!typed.empty) input = String(typed.value).trim();
		}
		if (input !== undefined) argv.push("--input", input);
	}
	io.out(p.dim(`${m.runs}: esteira ${argv.map(shellQuote).join(" ")}`));
	const values: Values = { pipe: key };
	if (action === "mermaid") values.open = true;
	const at = argv.indexOf("--input");
	if (at > 0) values.input = argv[at + 1];
	return dispatch(s, action, [target], values);
}
