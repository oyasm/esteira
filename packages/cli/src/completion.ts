/**
 * Shell completions: esteira completion zsh|bash|fish prints a script built from the command table. Pipe
 * names complete through the hidden "esteira __complete pipes <target>". Layer: cli
 */
import {
	COMMANDS,
	type Command,
	FLAGS,
	type Flag,
	GLOBAL_FLAGS,
} from "./commands-table";
import type { Messages } from "./i18n";

export const SHELLS = ["zsh", "bash", "fish"] as const;
export type Shell = (typeof SHELLS)[number];

const names = Object.keys(COMMANDS) as Command[];
const flagsOf = (c: Command): Flag[] => [...COMMANDS[c].flags, ...GLOBAL_FLAGS];
const quote = (text: string) => text.replaceAll("'", "'\\''");

function bash(): string {
	const cases = names
		.map(
			(c) =>
				`\t\t${c}) opts="${flagsOf(c)
					.map((f) => `--${f}`)
					.join(" ")}" ;;`,
		)
		.join("\n");
	return `# esteira completion for bash: eval "$(esteira completion bash)"
_esteira() {
	local cur prev cmd opts
	cur="\${COMP_WORDS[COMP_CWORD]}"
	prev="\${COMP_WORDS[COMP_CWORD-1]}"
	cmd="\${COMP_WORDS[1]}"
	if [ "$COMP_CWORD" -eq 1 ]; then
		COMPREPLY=( $(compgen -W "${names.join(" ")}" -- "$cur") )
		return
	fi
	case "$prev" in
		--pipe)
			COMPREPLY=( $(compgen -W "$(esteira __complete pipes "\${COMP_WORDS[2]}" 2>/dev/null)" -- "$cur") )
			return ;;
		--lang) COMPREPLY=( $(compgen -W "en pt" -- "$cur") ); return ;;
	esac
	case "$cmd" in
${cases}
		completion) COMPREPLY=( $(compgen -W "zsh bash fish" -- "$cur") ); return ;;
	esac
	if [[ "$cur" == -* ]]; then
		COMPREPLY=( $(compgen -W "$opts" -- "$cur") )
	else
		COMPREPLY=( $(compgen -f -- "$cur") )
	fi
}
complete -o filenames -F _esteira esteira
`;
}

function zsh(m: Messages): string {
	const commands = names
		.map((c) => `\t\t'${c}:${quote(m.help.command[c] ?? "")}'`)
		.join("\n");
	const flagLine = (f: Flag) => {
		const spec = FLAGS[f];
		const help = quote(
			(m.help.flag[f] ?? "")
				.replaceAll("[", "(")
				.replaceAll("]", ")")
				.replaceAll(":", " "),
		);
		const repeat = "multiple" in spec ? "*" : "";
		if (spec.type === "boolean") return `\t\t\t\t'${repeat}--${f}[${help}]'`;
		const action =
			f === "pipe"
				? "_esteira_pipes"
				: "values" in spec
					? `(${spec.values.join(" ")})`
					: "file" in spec
						? "_files"
						: " ";
		return `\t\t\t\t'${repeat}--${f}=[${help}]:${f}:${action}'`;
	};
	const cases = names
		.map(
			(c) =>
				`\t\t${c})\n\t\t\t_arguments \\\n${flagsOf(c).map(flagLine).join(" \\\n")} \\\n\t\t\t\t'*:file:${c === "completion" ? "(zsh bash fish)" : "_files"}'\n\t\t\t;;`,
		)
		.join("\n");
	return `#compdef esteira
# esteira completion for zsh: esteira completion zsh > "\${fpath[1]}/_esteira"
_esteira_pipes() {
	local target=\${words[3]}
	local -a pipes
	pipes=(\${(f)"$(esteira __complete pipes "$target" 2>/dev/null)"})
	_describe 'pipe' pipes
}
_esteira() {
	local -a commands
	commands=(
${commands}
	)
	if (( CURRENT == 2 )); then
		_describe 'command' commands
		return
	fi
	case \${words[2]} in
${cases}
	esac
}
compdef _esteira esteira
`;
}

function fish(m: Messages): string {
	const lines = [
		"# esteira completion for fish: esteira completion fish | source",
		"complete -c esteira -f",
	];
	for (const c of names)
		lines.push(
			`complete -c esteira -n __fish_use_subcommand -a ${c} -d '${quote(m.help.command[c] ?? "")}'`,
		);
	for (const f of Object.keys(FLAGS) as Flag[]) {
		const spec = FLAGS[f];
		const takers = names.filter((c) => flagsOf(c).includes(f));
		const when = `__fish_seen_subcommand_from ${takers.join(" ")}`;
		let line = `complete -c esteira -n '${when}' -l ${f}`;
		if ("short" in spec) line += ` -s ${spec.short}`;
		if (spec.type === "string") line += " -r";
		if (f === "pipe")
			line +=
				" -a '(esteira __complete pipes (commandline -opc)[3] 2>/dev/null)'";
		else if ("values" in spec) line += ` -a '${spec.values.join(" ")}'`;
		else if ("file" in spec) line += " -F";
		lines.push(`${line} -d '${quote(m.help.flag[f] ?? "")}'`);
	}
	lines.push(
		"complete -c esteira -n '__fish_seen_subcommand_from completion' -a 'zsh bash fish'",
		`complete -c esteira -n 'not __fish_use_subcommand; and not __fish_seen_subcommand_from completion' -F`,
	);
	return `${lines.join("\n")}\n`;
}

/** The completion script of a shell. */
export function completion(shell: Shell, m: Messages): string {
	return shell === "bash" ? bash() : shell === "zsh" ? zsh(m) : fish(m);
}
