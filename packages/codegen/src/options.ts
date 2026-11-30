/**
 * The options of toTypeScript: where each name of the registry is imported from, the type names of the
 * entry and the output, and the name of the exported pipe.
 * Layer: packages (codegen).
 */

/** Where one name of the registry comes from in the generated file. */
export interface ImportRef {
	/** Module specifier written in the import ("./functions", "@acme/payments"). */
	readonly from: string;
	/** Name exported by the module; default: the name in the registry. */
	readonly export?: string;
}

/** A table of import references by registry name. */
export type ImportTable = { readonly [name: string]: ImportRef };

/** The modules the names of the spec are imported from, by the table of the registry they belong to. */
export interface CodegenImports {
	/** Functions of "use", "wait.validate" and "undo". */
	readonly functions?: ImportTable;
	/** Pipes mounted by name ({ "pipe": "name" }). */
	readonly pipes?: ImportTable;
	/** Codecs of the "codec" policy key. */
	readonly codecs?: ImportTable;
	/** Retry conditions of "retry": { "when": name }. */
	readonly retryWhen?: ImportTable;
	/** Types named in typeNames, imported with `import type`; a name absent here is written as it is. */
	readonly types?: ImportTable;
}

/** Options of toTypeScript. */
export interface CodegenOptions {
	/** Where every function, pipe, codec and retry condition the spec names is imported from. */
	readonly imports?: CodegenImports;
	/** Type arguments of the generated pipe; default `unknown` for both. */
	readonly typeNames?: {
		/** Type of the entry (pipe<Entry, Output>). */
		readonly entry?: string;
		/** Type of the output. */
		readonly output?: string;
	};
	/** Name of the exported const; default: the name of the spec in camelCase. */
	readonly exportName?: string;
	/** How nodes are written; "literal" (object literals, the only style) by default. */
	readonly style?: "literal";
}
