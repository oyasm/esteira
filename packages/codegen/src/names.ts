/**
 * Identifiers of the generated file: names claimed once (helpers, lambda parameters, imports, consts), and
 * the import declarations of the registry names the spec uses.
 * Layer: packages (codegen).
 */
import type { CodegenImports, ImportRef } from "./options";

const KEYWORDS = new Set(
	(
		"break case catch class const continue debugger default delete do else enum export extends false " +
		"finally for function if import in instanceof new null return super switch this throw true try " +
		"typeof var void while with yield let static implements interface package private protected public " +
		"await async of type any unknown never undefined NaN Infinity arguments eval"
	).split(" "),
);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** A camelCase identifier made of the words of text ("saga-json" -> "sagaJson"). */
export function identifierOf(text: string): string {
	const words = text.split(/[^A-Za-z0-9_$]+/).filter((word) => word !== "");
	const joined = words
		.map((word, index) =>
			index === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1),
		)
		.join("");
	if (joined === "") return "_";
	return /^[0-9]/.test(joined) ? `_${joined}` : joined;
}

/** The identifiers taken in the generated file; each claim gets one no other claim has. */
export class Names {
	readonly #taken: Set<string>;

	constructor(reserved: Iterable<string>) {
		this.#taken = new Set(reserved);
	}

	claim(hint: string): string {
		const base = identifierOf(hint);
		let id = base;
		for (let n = 2; this.#taken.has(id) || KEYWORDS.has(id); n++)
			id = `${base}${n}`;
		this.#taken.add(id);
		return id;
	}
}

/** The registry tables a spec names entries of. */
export type ImportKind =
	| "functions"
	| "pipes"
	| "codecs"
	| "retryWhen"
	| "schemas";

interface Binding {
	readonly local: string;
	readonly exported: string;
	readonly type: boolean;
}

/** The imports of a generated file: each registry name resolved once to a local identifier. */
export class Imports {
	readonly #locals = new Map<string, string>();
	readonly #modules = new Map<string, Binding[]>();

	constructor(
		readonly table: CodegenImports,
		readonly names: Names,
	) {}

	/** Whether options.imports has an entry for a registry name. */
	has(kind: ImportKind, name: string): boolean {
		return refOf(this.table[kind], name) !== undefined;
	}

	/** The local identifier of a registry name; throws when options.imports has no entry for it. */
	local(kind: ImportKind, name: string): string {
		const ref = refOf(this.table[kind], name);
		if (ref === undefined)
			throw new TypeError(
				`@esteira/codegen: no import for ${kind} "${name}" (give options.imports.${kind}["${name}"])`,
			);
		return this.#bind(`${kind}:${name}`, ref, name, false);
	}

	/** A type name as written: imported when options.imports.types has it. */
	type(name: string): string {
		const ref = refOf(this.table.types, name);
		return ref === undefined
			? name
			: this.#bind(`types:${name}`, ref, name, true);
	}

	#bind(key: string, ref: ImportRef, name: string, type: boolean): string {
		const known = this.#locals.get(key);
		if (known !== undefined) return known;
		const exported = ref.export ?? name;
		const local = this.names.claim(IDENTIFIER.test(exported) ? exported : name);
		this.#locals.set(key, local);
		const bindings = this.#modules.get(ref.from) ?? [];
		bindings.push({ local, exported, type });
		this.#modules.set(ref.from, bindings);
		return local;
	}

	/** The import declarations, one per module, sorted by module. */
	lines(): string[] {
		return [...this.#modules.entries()]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([from, bindings]) => importLine(from, bindings));
	}
}

const refOf = (
	table: { readonly [name: string]: ImportRef } | undefined,
	name: string,
): ImportRef | undefined =>
	table !== undefined && Object.hasOwn(table, name) ? table[name] : undefined;

function importLine(from: string, bindings: readonly Binding[]): string {
	const types = bindings.every((binding) => binding.type);
	const specifiers = bindings.map(({ local, exported, type }) => {
		const name = IDENTIFIER.test(exported)
			? exported
			: JSON.stringify(exported);
		const text = name === local ? local : `${name} as ${local}`;
		return type && !types ? `type ${text}` : text;
	});
	const keyword = types ? "import type" : "import";
	return `${keyword} { ${specifiers.join(", ")} } from ${JSON.stringify(from)};`;
}
