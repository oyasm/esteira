/**
 * Colors for the terminal without a library: a painter for 16, 256 and true colors (or none), a gradient, a
 * rounded box and the palette of the statuses (the brand and code colors of the site). Pure strings, so the colored output needs no React and the
 * Ink screens use the same palette. Layer: cli
 */

/** 0 no color, 1 the 16 basic colors, 2 256 colors, 3 true color. */
export type ColorLevel = 0 | 1 | 2 | 3;

type Rgb = readonly [number, number, number];

/** The brand gradient: the tomato reds of the site, from the strong red to the red on dark (no orange). */
export const BRAND: readonly Rgb[] = [
	[207, 43, 31],
	[229, 56, 43],
	[240, 74, 60],
];

/**
 * The color of each status (and of the tones of boxes): the code colors of the site (the --code-* set of
 * the "Esteira" collection), made for a dark terminal. Error, timeout and aborted share the magenta.
 */
export const TONES = {
	ok: [61, 203, 133],
	error: [240, 85, 158],
	running: [90, 162, 255],
	suspended: [240, 188, 31],
	restored: [166, 139, 255],
	undone: [166, 139, 255],
	aborted: [240, 85, 158],
	timeout: [240, 85, 158],
	pending: [148, 139, 129],
	skipped: [148, 139, 129],
	accent: [240, 74, 60],
	tag: [166, 139, 255],
	muted: [166, 157, 146],
	info: [90, 162, 255],
	warn: [240, 188, 31],
} as const satisfies Record<string, Rgb>;

export type Tone = keyof typeof TONES;

/** The basic color nearest to each tone, for 16 colors. */
const BASIC: Record<Tone, number> = {
	ok: 32,
	error: 35,
	running: 34,
	suspended: 33,
	restored: 95,
	undone: 95,
	aborted: 35,
	timeout: 35,
	pending: 90,
	skipped: 90,
	accent: 31,
	tag: 95,
	muted: 90,
	info: 34,
	warn: 33,
};

const ESC = "\x1b[";

function rgbCode(rgb: Rgb, level: ColorLevel): string {
	const [r, g, b] = rgb;
	if (level === 3) return `38;2;${r};${g};${b}`;
	const to6 = (v: number) => Math.round((v / 255) * 5);
	return `38;5;${16 + 36 * to6(r) + 6 * to6(g) + to6(b)}`;
}

/** What paints text, at one color level; at level 0 every function gives the text back. */
export interface Paint {
	readonly level: ColorLevel;
	tone(tone: Tone, text: string): string;
	rgb(rgb: Rgb, text: string): string;
	bold(text: string): string;
	dim(text: string): string;
	italic(text: string): string;
	gradient(text: string, stops?: readonly Rgb[]): string;
}

/** A painter at a color level. */
export function painter(level: ColorLevel): Paint {
	const wrap = (open: string, close: string) => (text: string) =>
		level === 0 || text === "" ? text : `${ESC}${open}m${text}${ESC}${close}m`;
	const rgb = (color: Rgb, text: string) =>
		level === 0 || text === ""
			? text
			: `${ESC}${level === 1 ? "31" : rgbCode(color, level)}m${text}${ESC}39m`;
	return {
		level,
		tone: (tone, text) =>
			level === 0 || text === ""
				? text
				: `${ESC}${level === 1 ? BASIC[tone] : rgbCode(TONES[tone], level)}m${text}${ESC}39m`,
		rgb,
		bold: wrap("1", "22"),
		dim: wrap("2", "22"),
		italic: wrap("3", "23"),
		gradient: (text, stops = BRAND) => {
			if (level === 0) return text;
			if (level === 1) return `${ESC}31m${text}${ESC}39m`;
			const chars = [...text];
			const span = Math.max(1, chars.length - 1);
			return (
				chars
					.map((ch, i) =>
						ch === " "
							? ch
							: `${ESC}${rgbCode(mix(stops, i / span), level)}m${ch}`,
					)
					.join("") + `${ESC}39m`
			);
		},
	};
}

/** The color at t (0..1) along the stops. */
export function mix(stops: readonly Rgb[], t: number): Rgb {
	if (stops.length === 1) return stops[0] as Rgb;
	const at = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
	const i = Math.min(Math.floor(at), stops.length - 2);
	const f = at - i;
	const [a, b] = [stops[i] as Rgb, stops[i + 1] as Rgb];
	return [0, 1, 2].map((k) => {
		const from = a[k] ?? 0;
		return Math.round(from + ((b[k] ?? 0) - from) * f);
	}) as unknown as Rgb;
}

/** The hex of an rgb color (Ink takes hex colors). */
export const hex = (rgb: Rgb): string =>
	`#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that starts an ANSI color
const ANSI = /\x1b\[[0-9;]*m/g;

/** The text without its colors. */
export const strip = (text: string): string => text.replace(ANSI, "");

/** The columns text takes on screen (colors take none). */
export const width = (text: string): number => [...strip(text)].length;

/** A line cut to `room` columns: kept as it is when it fits, else its text without colors, wrapped. */
function fit(line: string, room: number): string[] {
	if (width(line) <= room) return [line];
	const out: string[] = [];
	let rest = [...strip(line)];
	while (rest.length > room) {
		const chunk = rest.slice(0, room);
		const space = chunk.lastIndexOf(" ");
		const cut = space > room / 2 ? space + 1 : room;
		out.push(rest.slice(0, cut).join("").trimEnd());
		rest = rest.slice(cut);
	}
	if (rest.length > 0) out.push(rest.join(""));
	return out;
}

/** Lines in a rounded box with an optional title on its top border; long lines wrap to the terminal. */
export function box(
	paint: Paint,
	lines: readonly string[],
	options: { title?: string; tone?: Tone; columns?: number } = {},
): string[] {
	const tone = options.tone ?? "muted";
	const edge = (text: string) => paint.tone(tone, text);
	const room = Math.max(20, (options.columns ?? 100) - 4);
	let title = options.title ?? "";
	if (width(title) > room - 2)
		title = `${[...strip(title)].slice(0, room - 3).join("")}…`;
	const body = lines.flatMap((line) => fit(line, room));
	const inner = Math.min(
		room,
		Math.max(0, ...body.map(width), title ? width(title) + 2 : 0),
	);
	const head = title ? ` ${paint.bold(paint.tone(tone, title))} ` : "";
	const top =
		edge("╭─") +
		head +
		edge(`${"─".repeat(Math.max(0, inner + 1 - width(head)))}╮`);
	const rows = body.map(
		(line) =>
			`${edge("│")} ${line}${" ".repeat(Math.max(0, inner - width(line)))} ${edge("│")}`,
	);
	return [top, ...rows, edge(`╰${"─".repeat(inner + 2)}╯`)];
}

const LOGO = [
	["      ", "     ", " _   ", "      ", " _ ", "      ", "       "],
	["  ___ ", " ___ ", "| |_ ", "  ___ ", "(_)", " _ __ ", "  __ _ "],
	[" / _ \\", "/ __|", "| __|", " / _ \\", "| |", "| '__|", " / _` |"],
	["|  __/", "\\__ \\", "| |_ ", "|  __/", "| |", "| |   ", "| (_| |"],
	[" \\___|", "|___/", " \\__|", " \\___|", "|_|", "|_|   ", " \\__,_|"],
].map((row) => row.join(""));

/** The esteira logo in the brand gradient, with the tagline and the version under it. */
export function banner(
	paint: Paint,
	tagline: string,
	version?: string,
): string[] {
	const logo =
		paint.level === 0 ? ["esteira"] : LOGO.map((line) => paint.gradient(line));
	const belt = paint.gradient("▰".repeat(LOGO[0]?.length ?? 32));
	const under = `${paint.dim(tagline)}${version ? paint.tone("muted", `  v${version}`) : ""}`;
	return paint.level === 0 ? [...logo, under] : [...logo, belt, under];
}
