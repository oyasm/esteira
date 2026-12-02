/**
 * A hint for what went wrong: the next thing to try, by the shape of the error. Layer: cli
 */
import { failureOf } from "@esteira/core";
import type { Messages } from "./i18n";
import { UsageError } from "./io";

/** The hint of an error, in the CLI's language, when one helps. */
export function hintFor(error: unknown, m: Messages): string | undefined {
	if (error instanceof UsageError)
		return error.hint ? m.hints[error.hint] : undefined;
	const e = error as { code?: unknown; message?: unknown } | null;
	const code = typeof e?.code === "string" ? e.code : "";
	const message = typeof e?.message === "string" ? e.message : "";
	if (
		code === "ERR_UNKNOWN_FILE_EXTENSION" ||
		code === "ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING" ||
		/Unknown file extension "\.tsx?"|type stripping/i.test(message)
	)
		return m.hints.typescript;
	if (code === "ERR_MODULE_NOT_FOUND") return m.hints.notFound;
	if (failureOf(error)?.phase === "signal") return m.hints.signalRefused;
	return undefined;
}
