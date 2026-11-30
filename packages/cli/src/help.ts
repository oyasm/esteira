/**
 * The help, built from the command table in the CLI's language: every command, or one command and its
 * flags. Colored with the banner in a terminal; plain otherwise. Layer: cli
 */
import {
	COMMANDS,
	type Command,
	FLAGS,
	type Flag,
	GLOBAL_FLAGS,
} from "./commands-table";
import type { Messages } from "./i18n";
import { banner, type Paint, width } from "./ui/theme";

const GROUPS = [
	"choose",
	"draw",
	"run",
	"snapshot",
	"json",
	"general",
] as const;

/** Text wrapped at `columns`, the lines after the first indented by `indent`. */
function wrap(text: string, columns: number, indent: number): string {
	const room = Math.max(30, columns - indent);
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		if (line && width(line) + 1 + width(word) > room) {
			lines.push(line);
			line = word;
		} else line = line ? `${line} ${word}` : word;
	}
	lines.push(line);
	return lines.join(`\n${" ".repeat(indent)}`);
}

/** The column where descriptions start, the same for every row of the help. */
const COLUMN = 30;

function rows(
	paint: Paint,
	items: readonly [string, string][],
	columns: number,
	tone: "accent" | "tag",
): string[] {
	return items.map(([name, text]) => {
		const [word = "", ...rest] = name.split(" ");
		const head =
			paint.bold(paint.tone(tone, word)) +
			(rest.length ? ` ${paint.tone("muted", rest.join(" "))}` : "");
		const used = 2 + name.length;
		const pad =
			used + 2 <= COLUMN
				? " ".repeat(COLUMN - used)
				: `\n${" ".repeat(COLUMN)}`;
		return `  ${head}${pad}${wrap(text, columns, COLUMN)}`;
	});
}

const flagName = (f: Flag) => {
	const spec = FLAGS[f];
	return `--${f}${"arg" in spec ? ` ${spec.arg}` : ""}`;
};

/** The help of every command, or of one. */
export function help(
	m: Messages,
	paint: Paint,
	options: { command?: Command; columns?: number; version?: string } = {},
): string {
	const columns = Math.min(options.columns ?? 100, 110);
	const title = (text: string) => paint.bold(paint.tone("accent", text));
	const out: string[] = [];
	if (paint.level > 0)
		out.push(...banner(paint, m.tagline, options.version), "");
	else out.push(`esteira: ${m.tagline}`, "");

	const command = options.command;
	if (command) {
		const spec = COMMANDS[command];
		out.push(
			`${title(`${m.help.usage}:`)} esteira ${paint.bold(command)} ${spec.args} [options]`,
			"",
		);
		out.push(`  ${m.help.command[command] ?? ""}`, "");
		const flags = [...spec.flags, ...GLOBAL_FLAGS] as Flag[];
		out.push(title(m.help.options));
		out.push(
			...rows(
				paint,
				flags.map((f) => [flagName(f), m.help.flag[f] ?? ""]),
				columns,
				"tag",
			),
		);
		return out.join("\n");
	}

	out.push(`${title(`${m.help.usage}:`)} esteira <command> [options]`, "");
	out.push(title(m.help.commands));
	out.push(
		...rows(
			paint,
			(Object.keys(COMMANDS) as Command[]).map((c) => [
				`${c} ${COMMANDS[c].args}`,
				m.help.command[c] ?? "",
			]),
			columns,
			"accent",
		),
	);
	for (const group of GROUPS) {
		const flags = (Object.keys(FLAGS) as Flag[]).filter(
			(f) => FLAGS[f].group === group,
		);
		out.push("", title(m.help.groups[group] ?? group));
		out.push(
			...rows(
				paint,
				flags.map((f) => [flagName(f), m.help.flag[f] ?? ""]),
				columns,
				"tag",
			),
		);
	}
	out.push(
		"",
		...m.help.footer.map((line) => paint.dim(wrap(line, columns, 0))),
	);
	return out.join("\n");
}
