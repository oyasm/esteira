/**
 * The one table of the command line: every command (its arguments and flags) and every flag (its type and
 * group). The parseArgs options, the flags a command accepts, the colored help, the suggestions and the shell
 * completions all come from here; the words of the help come from the messages of the language. Layer: cli
 */

/** A flag of the command line. */
export interface FlagSpec {
	readonly type: "string" | "boolean";
	readonly short?: string;
	readonly multiple?: boolean;
	/** The placeholder of its value in the help. */
	readonly arg?: string;
	/** The help section it is listed in. */
	readonly group: "choose" | "draw" | "run" | "snapshot" | "json" | "general";
	/** Completed with files (zsh, fish). */
	readonly file?: boolean;
	/** The values it takes, for completions. */
	readonly values?: readonly string[];
}

export const FLAGS = {
	pipe: { type: "string", arg: "<name>", group: "choose" },
	registry: { type: "string", arg: "<module>", group: "choose", file: true },
	mermaid: { type: "boolean", group: "draw" },
	link: { type: "boolean", group: "draw" },
	open: { type: "boolean", group: "draw" },
	out: { type: "string", short: "o", arg: "<file>", group: "draw", file: true },
	input: { type: "string", short: "i", arg: "<json|@file>", group: "run" },
	parent: { type: "string", arg: "<json|@file>", group: "run" },
	"run-id": { type: "string", arg: "<id>", group: "run" },
	watch: { type: "boolean", short: "w", group: "run" },
	events: { type: "boolean", group: "run" },
	capture: { type: "boolean", group: "run" },
	save: { type: "string", arg: "<file>", group: "run", file: true },
	"no-output": { type: "boolean", group: "run" },
	stack: { type: "boolean", group: "run" },
	snapshot: { type: "string", arg: "<file>", group: "run", file: true },
	rerun: { type: "string", multiple: true, arg: "<path>", group: "run" },
	signal: { type: "string", multiple: true, arg: "<path=json>", group: "run" },
	state: { type: "boolean", group: "snapshot" },
	strict: { type: "boolean", group: "json" },
	json: { type: "boolean", group: "general" },
	plain: { type: "boolean", group: "general" },
	lang: {
		type: "string",
		arg: "<en|pt>",
		group: "general",
		values: ["en", "pt"],
	},
	help: { type: "boolean", short: "h", group: "general" },
} as const satisfies Record<string, FlagSpec>;

export type Flag = keyof typeof FLAGS;

/** A command of the command line. */
export interface CommandSpec {
	/** Its arguments, as the help shows them. */
	readonly args: string;
	readonly min: number;
	readonly max: number;
	/** The flags it takes besides the global ones. */
	readonly flags: readonly Flag[];
}

const DRAW = ["mermaid", "link", "open", "out"] as const;
const RUN = [
	"pipe",
	"registry",
	...DRAW,
	"parent",
	"watch",
	"events",
	"capture",
	"save",
	"no-output",
	"stack",
] as const;

export const COMMANDS = {
	list: {
		args: "<module|spec.json>",
		min: 1,
		max: 1,
		flags: ["registry", "json"],
	},
	tree: {
		args: "<module|spec.json>",
		min: 1,
		max: 1,
		flags: ["pipe", "registry", "json"],
	},
	mermaid: {
		args: "<module|spec.json>",
		min: 1,
		max: 1,
		flags: ["pipe", "registry", ...DRAW],
	},
	run: {
		args: "<module|spec.json>",
		min: 1,
		max: 1,
		flags: [...RUN, "input", "run-id", "json"],
	},
	resume: {
		args: "<module|spec.json> --snapshot <file>",
		min: 1,
		max: 1,
		flags: [...RUN, "snapshot", "rerun", "signal", "json"],
	},
	snapshot: {
		args: "<file> [module|spec.json]",
		min: 1,
		max: 2,
		flags: ["pipe", "registry", ...DRAW, "state", "json"],
	},
	validate: {
		args: "<spec.json>",
		min: 1,
		max: 1,
		flags: ["registry", "json"],
	},
	json: {
		args: "<module|spec.json>",
		min: 1,
		max: 1,
		flags: ["pipe", "registry", "out", "strict"],
	},
	completion: { args: "<zsh|bash|fish>", min: 1, max: 1, flags: [] },
} as const satisfies Record<string, CommandSpec>;

export type Command = keyof typeof COMMANDS;

/** The flags every command takes. */
export const GLOBAL_FLAGS: readonly Flag[] = ["help", "plain", "lang"];

/** The options of parseArgs. */
export const PARSE_OPTIONS = Object.fromEntries(
	Object.entries(FLAGS).map(([name, spec]) => [
		name,
		{
			type: spec.type,
			...("short" in spec ? { short: spec.short } : {}),
			...("multiple" in spec ? { multiple: spec.multiple } : {}),
		},
	]),
) as {
	[K in Flag]: (typeof FLAGS)[K] extends { multiple: true }
		? { type: (typeof FLAGS)[K]["type"]; multiple: true }
		: { type: (typeof FLAGS)[K]["type"] };
};

export const isCommand = (name: string): name is Command =>
	Object.hasOwn(COMMANDS, name);

/** True when the command takes the flag. */
export const accepts = (command: Command, flag: string): boolean =>
	GLOBAL_FLAGS.includes(flag as Flag) ||
	(COMMANDS[command].flags as readonly string[]).includes(flag);

/** The commands that take a flag. */
export const takers = (flag: string): Command[] =>
	(Object.keys(COMMANDS) as Command[]).filter((c) => accepts(c, flag));
