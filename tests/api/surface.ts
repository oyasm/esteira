/**
 * Shared helper for the API guards: builds a TS program over the public entry points and
 * lists their exports. Uses the TS 5.9 compiler installed as "typescript-language-service".
 */
import ts from "typescript-language-service";

const ROOT = new URL("../../", import.meta.url).pathname;

/** Public entry points: subpath name -> source file. */
export const ENTRIES: Record<string, string> = {
	esteira: "src/index.ts",
	"esteira/testing": "src/testing/index.ts",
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
}

export function loadSurface(): Surface {
	const program = ts.createProgram(
		Object.values(ENTRIES).map((file) => ROOT + file),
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
	return { checker, exports };
}
