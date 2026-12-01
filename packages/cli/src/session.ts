/**
 * A command line being served: its language, its mode (plain, color, rich), the painter, and the ways to
 * print a tree, an error, JSON and a summary in them. Plain English prints what the CLI always printed.
 * Layer: cli
 */
import type { MonitorNode, RunView } from "@esteira/core/observe";
import { errorParts, formatError } from "./format";
import { hintFor } from "./hints";
import { type Locale, type Messages, messages } from "./i18n";
import { type Io, UsageError } from "./io";
import type { Mode } from "./mode";
import type { Rich } from "./ui/contract";
import { box, type ColorLevel, type Paint, painter } from "./ui/theme";
import { paintTree, toneOf } from "./ui/tree-tokens";

export class Session {
	readonly m: Messages;
	readonly paint: Paint;
	#rich: Promise<Rich> | undefined;

	constructor(
		readonly io: Io,
		readonly locale: Locale,
		readonly mode: Mode,
		level: ColorLevel,
		/** --json: one JSON document on stdout, nothing else there. */
		readonly json = false,
		/** The interactive screens to use instead of the real ones (tests). */
		rich?: Rich,
	) {
		if (rich) this.#rich = Promise.resolve(rich);
		this.m = messages(locale);
		this.paint = painter(mode === "plain" ? 0 : level);
	}

	/** True when the output is exactly the plain English of before. */
	get classic(): boolean {
		return this.mode === "plain" && this.locale === "en";
	}

	get columns(): number {
		return this.io.columns || this.io.stdout?.columns || 100;
	}

	/** The interactive screens, loaded on first use; undefined outside the rich mode. */
	rich(): Promise<Rich> | undefined {
		if (this.mode !== "rich") return undefined;
		this.#rich ??= import("./ui/rich").then((ui) => ui.createRich(this));
		return this.#rich;
	}

	/** A tree of renderTree, painted and in the CLI's language. */
	tree(text: string): string {
		return this.classic ? text : paintTree(this.paint, this.m, text);
	}

	/** The lines of an error: plain, or a red box with the hint. */
	error(error: unknown, stack = false): string[] {
		if (error instanceof UsageError) {
			const text = `esteira: ${error.say(this.m)}`;
			if (this.mode === "plain") return [text];
			const hint = error.hint ? this.m.hints[error.hint] : undefined;
			return [
				this.paint.bold(this.paint.tone("error", `✗ ${text}`)),
				...(hint
					? [`  ${this.paint.tone("info", `${this.m.hint}:`)} ${hint}`]
					: []),
			];
		}
		if (this.mode === "plain") return formatError(error, stack, this.m);
		const parts = errorParts(error, this.m);
		const p = this.paint;
		const hint = hintFor(error, this.m);
		const body = parts.lines.map((line) => {
			const at = line.indexOf(": ");
			return at > 0
				? p.tone("muted", line.slice(0, at + 1)) + line.slice(at + 1)
				: line;
		});
		if (hint) body.push(`${p.tone("info", `${this.m.hint}:`)} ${hint}`);
		const lines = box(p, body.length > 0 ? body : [p.bold(parts.head)], {
			title: body.length > 0 ? `✗ ${parts.head}` : "✗",
			tone: "error",
			columns: this.columns,
		});
		if (stack && parts.stack) lines.push(p.dim(parts.stack));
		return lines;
	}

	/** JSON text, colored when the output is. */
	highlight(text: string): string {
		if (this.paint.level === 0) return text;
		const p = this.paint;
		return text.replace(
			/("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
			(
				all,
				str: string | undefined,
				colon: string | undefined,
				lit: string | undefined,
				num: string | undefined,
			) => {
				if (str !== undefined)
					return colon ? p.tone("tag", str) + colon : p.tone("ok", str);
				if (lit !== undefined) return p.tone("accent", lit);
				if (num !== undefined) return p.tone("warn", num);
				return all;
			},
		);
	}

	/** "label:" painted as a heading. */
	label(text: string): string {
		return this.mode === "plain"
			? text
			: this.paint.bold(this.paint.tone("accent", text));
	}

	/** A line of success ("✓ ...") */
	ok(text: string): string {
		return this.mode === "plain"
			? `✓ ${text}`
			: this.paint.tone("ok", `✓ ${text}`);
	}

	/** A line on stderr that is a note, dimmed. */
	note(text: string): void {
		this.io.err(this.mode === "plain" ? text : this.paint.dim(text));
	}
}

/** The statuses of a run's nodes, counted (the root not included). */
export function countStatuses(
	view: RunView | undefined,
): Record<string, number> {
	const counts: Record<string, number> = {};
	const walk = (node: MonitorNode) => {
		for (const child of node.children) {
			counts[child.status] = (counts[child.status] ?? 0) + 1;
			walk(child);
		}
	};
	if (view) walk(view.root);
	return counts;
}

/** The one-line summary of a run: its status, the counts by status, and how long it took. */
export function summaryLine(s: Session, view: RunView | undefined): string {
	const p = s.paint;
	if (!view) return "";
	const counts = countStatuses(view);
	const parts = Object.entries(counts).map(([status, n]) =>
		p.tone(toneOf(status), `${n} ${s.m.status[status] ?? status}`),
	);
	const time =
		view.duration === undefined
			? ""
			: `  ${p.tone("muted", `${s.m.took} ${duration(view.duration)}`)}`;
	const status = p.bold(
		p.tone(toneOf(view.status), s.m.status[view.status] ?? view.status),
	);
	return `${p.gradient("▰▰▰")} ${status}  ${parts.join(p.dim(" · "))}${time}  ${p.dim(`${s.m.runId} ${view.runId}`)}`;
}

/** "250ms" below a second, "1.5s" from there on (as renderTree). */
export const duration = (ms: number): string =>
	ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
