import { expect, test } from "bun:test";
import ts from "typescript-language-service";
import { loadSurface } from "./surface";

const ROOT = new URL("../../", import.meta.url).pathname;

/** Entry points that must carry an @example (section 2b): exports by name, and members as "Type.member". */
const EXAMPLE_REQUIRED = ["pipe", "monitor", "createEngine"];
const MEMBER_EXAMPLE_REQUIRED = [
	"@esteira/core:Pipe.run",
	"@esteira/core:Pipe.resume",
	"@esteira/core:Pipe.start",
	"src/declare/types/declare.ts:PipeFactory.fromJSON",
	"src/declare/types/declare.ts:Chainable.pipe",
];

const { checker, exports, declarationTypes } = loadSurface();

function hasDoc(symbol: ts.Symbol): boolean {
	return (
		ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim() !==
		""
	);
}

function hasExample(symbol: ts.Symbol): boolean {
	return symbol.getJsDocTags(checker).some((tag) => tag.name === "example");
}

const id = (e: { entry: string; name: string }) => `${e.entry}:${e.name}`;

/** True for a symbol declared in our sources (not in lib.d.ts or in a dependency). */
const isOurs = (symbol: ts.Symbol) =>
	(symbol.declarations ?? []).some((d) =>
		d.getSourceFile().fileName.startsWith(`${ROOT}src/`),
	);

/**
 * The properties a user sees on hover for a public type: members of an interface (inherited ones
 * included), of an object type literal, or of each object member of a union or intersection.
 */
function propertiesOf(symbol: ts.Symbol): ts.Symbol[] {
	if (!(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)))
		return [];
	const type = checker.getDeclaredTypeOfSymbol(symbol);
	const parts = type.isUnion() ? type.types : [type];
	const seen = new Set<ts.Symbol>();
	for (const part of parts) {
		if (!(part.flags & ts.TypeFlags.Object) && !part.isIntersection()) continue;
		for (const property of checker.getPropertiesOfType(part))
			if (isOurs(property)) seen.add(property);
	}
	return [...seen];
}

const publicTypes: [string, ts.Symbol][] = [
	...exports.map((e): [string, ts.Symbol] => [id(e), e.symbol]),
	...declarationTypes,
];

test("every public export has TSDoc", () => {
	const missing = exports
		.filter((e) => !hasDoc(e.symbol))
		.map(id)
		.sort();
	expect(missing).toEqual([]);
});

test("every property of a public type (declaration nodes and RunOptions included) has TSDoc", () => {
	const missing = publicTypes
		.flatMap(([name, symbol]) =>
			propertiesOf(symbol)
				.filter((property) => !hasDoc(property))
				.map((property) => `${name}.${property.name}`),
		)
		.sort();
	expect([...new Set(missing)]).toEqual([]);
});

test("entry points carry an @example", () => {
	const lacking = exports
		.filter((e) => EXAMPLE_REQUIRED.includes(e.name) && !hasExample(e.symbol))
		.map(id);
	const byName = new Map(publicTypes);
	for (const member of MEMBER_EXAMPLE_REQUIRED) {
		const dot = member.lastIndexOf(".");
		const owner = byName.get(member.slice(0, dot));
		const property = owner
			? checker
					.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(owner))
					.find((p) => p.name === member.slice(dot + 1))
			: undefined;
		if (!property || !hasExample(property)) lacking.push(member);
	}
	expect(lacking.sort()).toEqual([]);
});
