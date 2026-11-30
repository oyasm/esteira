/**
 * How the CLI talks: plain text (pipes, CI, scripts, NO_COLOR), colored text, or rich screens (a live run,
 * pickers, prompts) in an interactive terminal. Pure: decided from the Io and the flags. Layer: cli
 */
import type { Io } from "./io";
import type { ColorLevel } from "./ui/theme";

export type Mode = "plain" | "color" | "rich";

export interface ModeFlags {
	readonly plain?: boolean;
	readonly json?: boolean;
	readonly events?: boolean;
}

const off = (v: string | undefined) => v === "0" || v === "false";

/** The colors the terminal shows: FORCE_COLOR, COLORTERM, TERM and the known true-color terminals. */
export function colorLevel(
	env: Readonly<Record<string, string | undefined>>,
): ColorLevel {
	const force = env.FORCE_COLOR;
	if (force === "1" || force === "2" || force === "3")
		return Number(force) as ColorLevel;
	if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? "")) return 3;
	if (
		/^(iTerm\.app|vscode|WezTerm|ghostty|Hyper|Tabby)$/.test(
			env.TERM_PROGRAM ?? "",
		)
	)
		return 3;
	if (/256/.test(env.TERM ?? "")) return 2;
	return 1;
}

/**
 * The mode and its color level. Plain when asked (--plain, --json, --events), when NO_COLOR or
 * FORCE_COLOR=0 or TERM=dumb say so, when the output is not a terminal (unless FORCE_COLOR), and for an Io
 * without env (tests, scripts that call cli()). Rich in an interactive terminal outside CI; colored otherwise.
 */
export function resolveMode(
	io: Io,
	flags: ModeFlags,
): { mode: Mode; level: ColorLevel } {
	const env = io.env;
	const plain = { mode: "plain", level: 0 } as const;
	if (!env || flags.plain || flags.json || flags.events) return plain;
	if (env.NO_COLOR || off(env.FORCE_COLOR) || env.TERM === "dumb") return plain;
	const forced = env.FORCE_COLOR !== undefined;
	if (!io.isTTY && !forced) return plain;
	const level = colorLevel(env);
	const interactive =
		io.isTTY &&
		io.stdin?.isTTY === true &&
		io.stdout !== undefined &&
		!env.CI &&
		!env.ESTEIRA_NO_TUI;
	return { mode: interactive ? "rich" : "color", level };
}
