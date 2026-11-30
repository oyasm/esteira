/**
 * Shared helper for the API guards: builds a TS program over the public entry points and
 * lists their exports. Uses the TS 5.9 compiler installed as "typescript-language-service".
 */
import ts from "typescript-language-service";

const ROOT = new URL("../../", import.meta.url).pathname;

/** Public entry points: subpath name -> source file. */
export const ENTRIES: Record<string, string> = {
	"@esteira/core": "src/index.ts",
	"@esteira/core/observe": "src/observe/index.ts",
	"@esteira/core/spec": "src/spec/index.ts",
	"@esteira/core/durable": "src/durable/index.ts",
	"@esteira/core/testing": "src/testing/index.ts",
};

/**
 * Types of the declaration that no entry exports by name (helpers would break inference, so nodes are
 * object literals typed by these) but whose keys the user writes: their hover is the documentation.
 * Source file -> type names.
 */
export const DECLARATION_TYPES: Record<string, string[]> = {
	"src/declare/types/stage.ts": [
		"Run",
		"When",
		"Strategy",
		"Mount",
		"Retry",
		"ParallelStage",
		"Wait",
	],
	"src/declare/types/core.ts": ["Clock", "Codec"],
	"src/declare/types/declare.ts": ["PipeFactory", "Chainable"],
	"src/declare/types/options.ts": ["RunOptions"],
	"src/domain/context.ts": ["TrailEntry"],
};

export interface PublicExport {
	entry: string;
	name: string;
	kind: "value" | "type";
	symbol: ts.Symbol;
}

export interface Surface {
	checker: ts.TypeChecker;
	exports: PublicExport[];
	/** The symbols of DECLARATION_TYPES, as "file:name" -> symbol. */
	declarationTypes: Map<string, ts.Symbol>;
}

export function loadSurface(): Surface {
	const program = ts.createProgram(
		[...Object.values(ENTRIES), ...Object.keys(DECLARATION_TYPES)].map(
			(file) => ROOT + file,
		),
		{
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.Preserve,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			allowImportingTsExtensions: true,
			noEmit: true,
			strict: true,
			skipLibCheck: true,
			types: [],
		},
	);
	const checker = program.getTypeChecker();
	const exports: PublicExport[] = [];
	for (const [entry, file] of Object.entries(ENTRIES)) {
		const source = program.getSourceFile(ROOT + file);
		const moduleSymbol = source && checker.getSymbolAtLocation(source);
		if (!moduleSymbol) throw new Error(`cannot load ${file}`);
		for (const exported of checker.getExportsOfModule(moduleSymbol)) {
			const symbol =
				exported.flags & ts.SymbolFlags.Alias
					? checker.getAliasedSymbol(exported)
					: exported;
			const kind = symbol.flags & ts.SymbolFlags.Value ? "value" : "type";
			exports.push({ entry, name: exported.name, kind, symbol });
		}
	}
	const declarationTypes = new Map<string, ts.Symbol>();
	for (const [file, names] of Object.entries(DECLARATION_TYPES)) {
		const source = program.getSourceFile(ROOT + file);
		const moduleSymbol = source && checker.getSymbolAtLocation(source);
		if (!moduleSymbol) throw new Error(`cannot load ${file}`);
		const all = checker.getExportsOfModule(moduleSymbol);
		for (const name of names) {
			const symbol = all.find((s) => s.name === name);
			if (!symbol) throw new Error(`${file} does not export ${name}`);
			declarationTypes.set(`${file}:${name}`, symbol);
		}
	}
	return { checker, exports, declarationTypes };
}
