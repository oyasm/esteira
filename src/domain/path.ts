/**
 * Rules of names and paths: which names a step or a case may take, and how a path splits into its
 * ancestors ("/" separates a nested pipe, ":" a strategy case). Layer: domain (pure functions).
 */

/** Characters that would collide with the path separators or the parallel group segment "(a+b)". */
const FORBIDDEN = /[/:+()]/;
/** "$" is the prefix of spec paths and "~" of item indexes. */
const FORBIDDEN_PREFIXES = ["$", "~"];
/** Keys of the state of a pipe level that a step cannot take. */
const RESERVED_STEP = new Set(["input", "parallel"]);
/** Keys that would reach Object.prototype. */
const RESERVED_ANY = new Set(["__proto__", "constructor", "prototype"]);

export type NameRole = "step" | "case";

/** Why a name is refused; the declaration layer turns it into its own error. */
export interface NameProblem {
	code: "invalid-name" | "reserved-name";
	message: string;
}

/** The problem with a step or case name, or undefined when it is valid. Case names may be "input" or "parallel". */
export function nameProblem(
	name: unknown,
	role: NameRole,
): NameProblem | undefined {
	if (typeof name !== "string" || name === "") {
		return {
			code: "invalid-name",
			message: `a ${role} name must be a non-empty string`,
		};
	}
	if (
		FORBIDDEN.test(name) ||
		FORBIDDEN_PREFIXES.some((prefix) => name.startsWith(prefix))
	) {
		return {
			code: "invalid-name",
			message: `the ${role} name "${name}" cannot contain / : + ( ) nor start with $ or ~`,
		};
	}
	if (RESERVED_ANY.has(name) || (role === "step" && RESERVED_STEP.has(name))) {
		return { code: "reserved-name", message: `"${name}" is a reserved name` };
	}
	return undefined;
}

/** "payment:card/auth" -> "payment:card" -> "payment" -> "" -> undefined; a group "(a+b)" -> "". */
export function parentPath(path: string): string | undefined {
	if (path === "") return undefined;
	const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf(":"));
	return cut < 0 ? "" : path.slice(0, cut);
}

/** The last segment of a path: "payment:card/auth" -> "auth". */
export function lastSegment(path: string): string {
	const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf(":"));
	return cut < 0 ? path : path.slice(cut + 1);
}

/** Ancestors from the closest to the farthest, without the path itself and without the root "". */
export function ancestorPaths(path: string): string[] {
	const out: string[] = [];
	for (
		let at = parentPath(path);
		at !== undefined && at !== "";
		at = parentPath(at)
	) {
		out.push(at);
	}
	return out;
}

/** True when path is the ancestor itself or lies under it ("/" children, ":" cases); "" contains everything. */
export function isWithin(path: string, ancestor: string): boolean {
	if (ancestor === "") return true;
	return (
		path === ancestor ||
		path.startsWith(`${ancestor}/`) ||
		path.startsWith(`${ancestor}:`)
	);
}
