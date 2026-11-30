import type { SpecIssue } from "../types";

/** A spec that cannot be loaded. issues lists every problem found, in spec order. */
export class InvalidSpec extends Error {
	override readonly name = "InvalidSpec";
	readonly issues: readonly SpecIssue[];
	constructor(issues: readonly SpecIssue[], pipe = "?") {
		const first = issues[0];
		const where = first
			? `${first.message} at ${first.pointer || "/"}${first.path ? ` (${first.path})` : ""}`
			: "no issue";
		const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
		super(`Invalid pipe spec "${pipe}": ${where}${more}`);
		this.issues = Object.freeze([...issues]);
	}
}
