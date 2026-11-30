/**
 * What the commands touch outside themselves: output, the working directory, a temporary directory and the
 * way a file is opened in the browser. Injected so the tests run the commands without a terminal. Layer: cli
 */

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
}

/** A mistake in the command line: printed with the usage hint and exit code 2. */
export class UsageError extends Error {
	override name = "UsageError";
}
