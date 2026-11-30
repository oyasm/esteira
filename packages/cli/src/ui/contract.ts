/**
 * What the interactive screens offer the commands, without React in its types: the commands import only this,
 * and load the screens (ink, react) with a dynamic import when the terminal is interactive. Layer: cli
 */
import type { Description, monitor, RunView } from "@esteira/core/observe";

type Monitor = ReturnType<typeof monitor>;

/** A choice of a picker. */
export interface Choice {
	readonly value: string;
	readonly label: string;
	/** Shown dimmed after the label. */
	readonly hint?: string;
}

/** How a live run ended: the value of `go`, and whether the user interrupted it (Ctrl+C). */
export interface LiveResult<T> {
	readonly outcome: T;
	readonly interrupted: boolean;
}

/** The interactive screens. */
export interface Rich {
	/** A list to pick from (arrows, type to filter); undefined when cancelled (esc). */
	select(
		title: string,
		choices: readonly Choice[],
	): Promise<string | undefined>;
	/**
	 * A line of JSON; undefined when skipped (esc). `check` refuses a value with a message, shown under the
	 * field until the user fixes it. An empty answer gives { empty: true } when allowed.
	 */
	prompt(
		title: string,
		options?: {
			readonly detail?: readonly string[];
			readonly allowEmpty?: boolean;
			/** Plain text, not JSON: the value is the string typed. */
			readonly text?: boolean;
			readonly check?: (value: unknown) => string | undefined;
		},
	): Promise<{ readonly value: unknown; readonly empty?: boolean } | undefined>;
	/** Draws the run live (spinners, progress) until `go` settles, then its summary. */
	runLive<T>(options: {
		readonly description: Description;
		readonly monitor: Monitor;
		readonly runId: string;
		readonly go: (signal: AbortSignal) => Promise<T>;
		readonly view: () => RunView | undefined;
	}): Promise<LiveResult<T>>;
}
