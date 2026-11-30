/**
 * The colored tree: each line of core's renderTree split into its parts (branch, label, tags, policy, status
 * and extras) and painted, the status word in the language of the CLI. A line it cannot read is kept as it
 * is. Joining the parts gives the line back (the tests check it), so the tree stays core's. Layer: cli
 */
import type { Messages } from "../i18n";
import type { Paint, Tone } from "./theme";

const STATUSES = [
	"pending",
	"running",
	"ok",
	"error",
	"aborted",
	"timeout",
	"skipped",
	"restored",
	"suspended",
	"undone",
] as const;

export type Status = (typeof STATUSES)[number];

/** One line of the tree, in parts. */
export interface TreeLine {
	readonly branch: string;
	readonly label: string;
	/** " [strategy async]", or "". */
	readonly tags: string;
	/** "  retry=1 timeout=50ms", or "". */
	readonly policy: string;
	/** The state of a run: "  ✓ ok" and what follows; absent without a run. */
	readonly state?: {
		readonly symbol: string;
		readonly status: Status;
		/** " 3ms attempts=2 → card ...", or "". */
		readonly extras: string;
		/** A map's "done/total". */
		readonly items?: { readonly done: number; readonly total: number };
	};
}

const BRANCH = /^((?:│ {2}| {3})*(?:├─ |└─ ))?/;
const STATE = new RegExp(`  ([·▶✓✗⊘⏱–↺⏸↶]) (${STATUSES.join("|")})((?: .*)?)$`);
const POLICY =
	/ {2}((?:retry=\S+|timeout=\S+|concurrency=\S+|settle)(?: (?:retry=\S+|timeout=\S+|concurrency=\S+|settle))*)$/;
const TAGS = / \[[^\]]+\]$/;
const ITEMS = /(?:^| )(\d+)\/(\d+)(?= |$)/;

/** The parts of a line of renderTree. */
export function tokenize(line: string): TreeLine {
	const branch = BRANCH.exec(line)?.[1] ?? "";
	let rest = line.slice(branch.length);
	let state: TreeLine["state"];
	const s = STATE.exec(rest);
	if (s) {
		const extras = s[3] ?? "";
		const items = ITEMS.exec(extras);
		state = {
			symbol: s[1] as string,
			status: s[2] as Status,
			extras,
			...(items
				? { items: { done: Number(items[1]), total: Number(items[2]) } }
				: {}),
		};
		rest = rest.slice(0, s.index);
	}
	const p = POLICY.exec(rest);
	const policy = p ? p[0] : "";
	if (p) rest = rest.slice(0, p.index);
	const t = TAGS.exec(rest);
	const tags = t ? t[0] : "";
	if (t) rest = rest.slice(0, t.index);
	return { branch, label: rest, tags, policy, ...(state ? { state } : {}) };
}

/** The line the parts came from. */
export function join(line: TreeLine): string {
	const state = line.state
		? `  ${line.state.symbol} ${line.state.status}${line.state.extras}`
		: "";
	return line.branch + line.label + line.tags + line.policy + state;
}

const TONE: Record<Status, Tone> = {
	pending: "pending",
	running: "running",
	ok: "ok",
	error: "error",
	aborted: "aborted",
	timeout: "timeout",
	skipped: "skipped",
	restored: "restored",
	suspended: "suspended",
	undone: "undone",
};

export const toneOf = (status: string): Tone =>
	TONE[status as Status] ?? "muted";

/** The extras painted: durations muted, attempts in yellow, the chosen case in the accent, an error in red. */
function paintExtras(paint: Paint, extras: string, status: Status): string {
	if (!extras) return "";
	const failed = status === "error" || status === "timeout";
	const words = extras.slice(1).split(" ");
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] as string;
		if (/^\d+(?:\.\d+)?(?:ms|s)$/.test(w)) out.push(paint.tone("muted", w));
		else if (/^attempts=\d+$/.test(w)) out.push(paint.tone("warn", w));
		else if (w === "→" && i + 1 < words.length)
			out.push(paint.tone("accent", `→ ${paint.bold(words[++i] as string)}`));
		else if (/^\d+\/\d+$/.test(w)) out.push(paint.bold(w));
		else if (failed) {
			out.push(paint.tone("error", words.slice(i).join(" ")));
			break;
		} else out.push(w);
	}
	return ` ${out.join(" ")}`;
}

/** One line painted, the status in the CLI's language; `symbol` replaces the status symbol (a spinner). */
export function paintLine(
	paint: Paint,
	m: Messages,
	line: TreeLine,
	root: boolean,
	symbol?: string,
): string {
	const label = root
		? paint.bold(paint.gradient(line.label))
		: paint.bold(line.label);
	const head =
		paint.dim(line.branch) +
		label +
		paint.tone("tag", line.tags) +
		paint.tone("muted", line.policy);
	if (!line.state) return head;
	const { status } = line.state;
	const tone = toneOf(status);
	const word = m.status[status] ?? status;
	const mark = paint.tone(tone, `${symbol ?? line.state.symbol} ${word}`);
	return `${head}  ${status === "pending" || status === "skipped" ? paint.dim(mark) : mark}${paintExtras(paint, line.state.extras, status)}`;
}

/** The whole tree painted (and translated); an unreadable line passes as it is. */
export function paintTree(paint: Paint, m: Messages, text: string): string {
	return text
		.split("\n")
		.map((line, i) => paintLine(paint, m, tokenize(line), i === 0))
		.join("\n");
}
