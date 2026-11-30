/**
 * Rules of names and paths: which names a step or a case may take, how a path splits into its ancestors
 * ("/" separates a nested pipe, ":" a strategy case), and the paths of map items ("items/~3", whose
 * template is "items/~"). Layer: domain (pure functions).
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

/** The segment of the target of a map in its template path ("items/~"); an item adds its index ("items/~3"). */
export const ITEM = "~";

/** The path of item index of the map at path: "items" and 3 -> "items/~3". */
export function itemPath(path: string, index: number): string {
	return `${path}/${ITEM}${index}`;
}

const ITEM_SEGMENT = /(^|\/)~\d+(?=$|[/:])/g;

/**
 * The template of a path: every item segment "~3" becomes "~" ("items/~3/x" -> "items/~/x"), so it can be
 * looked up among the compiled nodes. Names never start with "~", so only item segments match.
 */
export function normalizePath(path: string): string {
	return path.includes(ITEM) ? path.replace(ITEM_SEGMENT, `$1${ITEM}`) : path;
}

const ITEM_END = new RegExp(`(^|/)${ITEM}\\d+$`);
const ITEM_INDEX = new RegExp(`(?:^|/)${ITEM}(\\d+)(?=$|[/:])`, "g");

/** True for the path of a map item ("items/~3"), not for paths below it ("items/~3/x"). */
export function isItemPath(path: string): boolean {
	return ITEM_END.test(path);
}

/** The index of the innermost map item a path lies in ("a/~1/b/~2/x" -> 2), or undefined outside items. */
export function itemIndexOf(path: string): number | undefined {
	const found = [...path.matchAll(ITEM_INDEX)].at(-1);
	return found ? Number(found[1]) : undefined;
}

/**
 * The prefix of the level a node at path runs in: its path up to the last "/" ("a/b" -> "a", "a" -> ""). A
 * case runs in the level of its strategy ("pay:card" -> ""), and an item is a level of its own ("items/~3").
 */
export function levelPrefix(path: string): string {
	const base = path.replace(/:[^/:]*$/, "");
	if (isItemPath(base)) return base;
	const cut = base.lastIndexOf("/");
	return cut < 0 ? "" : base.slice(0, cut);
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
