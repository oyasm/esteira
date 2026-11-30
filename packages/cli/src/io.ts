/**
 * What the commands touch outside themselves: output, the working directory, a temporary directory, the
 * way a file is opened in the browser and, for colors and interactive screens, the environment and the
 * terminal's streams. Injected so the tests run the commands without a terminal. Layer: cli
 */
import { en, type Messages } from "./i18n/en";

/** A readable terminal stream, as Ink takes it. */
export interface InStream {
	readonly isTTY?: boolean;
}

/** A writable terminal stream, as Ink takes it. */
export interface OutStream {
	readonly isTTY?: boolean;
	readonly columns?: number;
	write(text: string): unknown;
}

/** The outside world of a command. */
export interface Io {
	/** Writes a line (a newline is added) to the standard output. */
	out(text: string): void;
	/** Writes a line (a newline is added) to the standard error. */
	err(text: string): void;
	/** Writes text as it is, without a newline (the live redraw of --watch). */
	raw(text: string): void;
	/** True when the standard output is a terminal: --watch redraws only then. */
	readonly isTTY: boolean;
	/** The directory relative paths are read from. */
	readonly cwd: string;
	/** Where --open writes its HTML page. */
	readonly tmpdir: string;
	/** Opens a file in the default application (the browser, for an HTML page). */
	open(file: string): void;
	/**
	 * The environment: NO_COLOR, FORCE_COLOR, TERM, CI, LANG, ESTEIRA_LANG... Without it the output is plain
	 * and English (what a script that calls cli() expects).
	 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** The locale the system reports (Intl), when the environment does not say one. */
	readonly locale?: string;
	/** The terminal's input, for the interactive screens. */
	readonly stdin?: InStream;
	/** The terminal's output, for the interactive screens. */
	readonly stdout?: OutStream;
	/** The terminal's error output. */
	readonly stderr?: OutStream;
	/** The width of the terminal. */
	readonly columns?: number;
}

/** A mistake in the command line: printed with the usage hint and exit code 2, in the CLI's language. */
export class UsageError extends Error {
	override name = "UsageError";
	constructor(
		/** The message in a language. */
		readonly say: (m: Messages) => string,
		/** A word the user may have meant. */
		readonly suggestion?: string,
		/** A hint (a key of messages.hints). */
		readonly hint?: keyof Messages["hints"],
	) {
		super(say(en));
	}
}
