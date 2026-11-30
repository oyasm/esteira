/**
 * The EsteiraError "invalid-spec" for a spec that cannot be loaded.
 * Layer: spec
 */
import { EsteiraError, type SpecIssue } from "../domain/errors";

/** Builds the EsteiraError "invalid-spec" for a spec that cannot be loaded: every issue, in spec order. */
export function invalidSpec(
	issues: readonly SpecIssue[],
	pipe = "?",
): EsteiraError<"invalid-spec"> {
	return new EsteiraError("invalid-spec", {
		issues: Object.freeze([...issues]),
		pipe,
	});
}
