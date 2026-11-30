/**
 * How a "$path" of a spec reads the state where it is written: at a stage of a pipe, at the level of a map
 * item (where "$parent" is the state around the map), or at a stage of a part of a split pipe (where what
 * earlier parts added arrives under "input").
 * Layer: packages (codegen).
 */

/** Reads paths for the code of one level; base is the expression holding a state of that level. */
export interface Scope {
	/** A path written at this level ("$root.a.b"), read from the lambda parameters s and ctx. */
	ref(root: string, segments: readonly string[]): string;
	/** The key root (then segments) of a state of this level held in base. */
	field(base: string, root: string, segments: readonly string[]): string;
	/** The whole state of this level held in base, as fromJSON gives it to a function. */
	whole(base: string): string;
}

/** The key under which a split pipe carries the parent of its first part. */
export const PARENT_KEY = "~parent";

const quote = (key: string): string => JSON.stringify(key);

/** at(base, "a", "b"): the generated read of keys from base. */
export function read(base: string, keys: readonly string[]): string {
	return keys.length === 0
		? `at(${base})`
		: `at(${base}, ${keys.map(quote).join(", ")})`;
}

/** A stage of a pipe: "$parent" is ctx.parent, any other root a key of the state. */
export const stageScope: Scope = {
	ref: (root, segments) =>
		root === "parent"
			? read("ctx.parent", segments)
			: read("s", [root, ...segments]),
	field: (base, root, segments) => read(base, [root, ...segments]),
	whole: (base) => read(base, []),
};

/** The level of a map item: "$input" is the item, "$parent" the state of the level around the map. */
export function itemScope(around: Scope): Scope {
	return {
		ref: (root, segments) => {
			if (root !== "parent") return read("s", [root, ...segments]);
			const [first, ...rest] = segments;
			return first === undefined
				? around.whole("ctx.parent")
				: around.field("ctx.parent", first, rest);
		},
		field: (base, root, segments) => read(base, [root, ...segments]),
		whole: (base) => read(base, []),
	};
}

/**
 * A stage of a part of a split pipe: the part's entry ("input") is the state the earlier parts carried, so
 * the names of this part are keys of the state and every other root (the pipe's "input" too) a key of input.
 */
export function partScope(own: ReadonlySet<string>): Scope {
	const field = (base: string, root: string, segments: readonly string[]) =>
		own.has(root)
			? read(base, [root, ...segments])
			: read(base, ["input", root, ...segments]);
	return {
		ref: (root, segments) =>
			root === "parent"
				? read("s", ["input", PARENT_KEY, ...segments])
				: field("s", root, segments),
		field,
		whole: (base) => `unsplit(${base})`,
	};
}
