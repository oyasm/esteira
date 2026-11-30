/**
 * The outcome of pipe.start(), from how its run ended: ok with the output, suspended (EsteiraError
 * "suspended": its snapshot and waits), or the error, with the last snapshot and the compensation when there are
 * any. Layer: declare.
 */
import { EsteiraError, failureOf } from "../domain/errors";

/** The outcome of a run that finished. */
export const ok = (output: unknown): object => ({ status: "ok", output });

/** The outcome of a run that threw: suspended, or failed. */
export function outcomeOf(error: unknown): object {
	if (error instanceof EsteiraError && error.code === "suspended")
		return {
			status: "suspended",
			snapshot: error.details.snapshot,
			waits: error.details.waits,
		};
	const info = failureOf(error);
	const outcome: Record<string, unknown> = { status: "error", error };
	if (info?.snapshot !== undefined) outcome.snapshot = info.snapshot;
	if (info?.compensation !== undefined)
		outcome.compensation = info.compensation;
	return outcome;
}
