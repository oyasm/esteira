import { expect, test } from "bun:test";
import ts from "typescript-language-service";
import { loadSurface } from "./surface";

/** Exports ("entry:name") still without TSDoc. The list may only shrink. */
const MISSING_TSDOC: string[] = [
	"esteira/testing:Walker",
	"esteira/testing:deferred",
	"esteira/testing:recordEvents",
	"esteira:AnyPipe",
	"esteira:Clock",
	"esteira:Context",
	"esteira:DeclarationCode",
	"esteira:Description",
	"esteira:InlinePipeSpec",
	"esteira:Mode",
	"esteira:Monitor",
	"esteira:MonitorNode",
	"esteira:MonitorOptions",
	"esteira:NodeKind",
	"esteira:NodeSpec",
	"esteira:NodeStatus",
	"esteira:Observer",
	"esteira:OpaqueReason",
	"esteira:ParallelSpec",
	"esteira:Pipe",
	"esteira:PipeEvent",
	"esteira:PipeRefSpec",
	"esteira:PipeSpec",
	"esteira:Redact",
	"esteira:RegisteredFunction",
	"esteira:Registry",
	"esteira:RetryOptions",
	"esteira:RunOptions",
	"esteira:RunStatus",
	"esteira:RunSummary",
	"esteira:RunView",
	"esteira:SnapshotMismatchReason",
	"esteira:SpecIssue",
	"esteira:SpecRetry",
	"esteira:StrategySpec",
	"esteira:TrailEntry",
	"esteira:UseSpec",
	"esteira:ValueSpec",
	"esteira:WhenSpec",
];

/** Entry points that must carry an @example (section 2b); names absent from the surface are skipped. */
const EXAMPLE_REQUIRED = ["pipe", "monitor", "fromJSON"];

/** Entry points still without @example. The list may only shrink. */
const MISSING_EXAMPLE: string[] = ["esteira:monitor", "esteira:pipe"];

const { checker, exports } = loadSurface();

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

test("every public export has TSDoc", () => {
	const missing = exports
		.filter((e) => !hasDoc(e.symbol))
		.map(id)
		.sort();
	const fresh = missing.filter((m) => !MISSING_TSDOC.includes(m));
	const fixed = MISSING_TSDOC.filter((m) => !missing.includes(m));
	expect({ undocumented: fresh, nowDocumented: fixed }).toEqual({
		undocumented: [],
		nowDocumented: [],
	});
});

test("entry points carry an @example", () => {
	const lacking = exports
		.filter((e) => EXAMPLE_REQUIRED.includes(e.name) && !hasExample(e.symbol))
		.map(id)
		.sort();
	const fresh = lacking.filter((m) => !MISSING_EXAMPLE.includes(m));
	const fixed = MISSING_EXAMPLE.filter((m) => !lacking.includes(m));
	expect({ withoutExample: fresh, nowHaveExample: fixed }).toEqual({
		withoutExample: [],
		nowHaveExample: [],
	});
});
