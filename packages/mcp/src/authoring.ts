/**
 * What the authoring tools answer, as plain functions over the registry source: the issues of a spec, its
 * drawing, an expression read from text and its TypeScript declaration. Nothing here runs a pipe: a spec is
 * built over ghosts when the real registry is unknown. Layer: mcp
 */
import { type CodegenOptions, toTypeScript } from "@esteira/codegen";
import { EsteiraError, pipe } from "@esteira/core";
import { renderTree, toMermaid } from "@esteira/core/observe";
import {
	type Expr,
	parseExpr,
	type Registry,
	type SpecIssue,
	validateSpec,
} from "@esteira/core/spec";
import {
	ghostRegistry,
	isPipeSpec,
	type RegistryManifest,
	validateSpecWith,
} from "@esteira/ui-model";
import { manifestOfNames, type RequiredNames, requiredNames } from "./infer";
import type { Source } from "./registry";

/** The issues of a spec; namesChecked says whether its names were looked up in a registry or a manifest. */
export type Validation = {
	valid: boolean;
	namesChecked: boolean;
	issues: SpecIssue[];
	/** Without a registry: the names the project must register for this spec to load. */
	requiredNames?: RequiredNames;
};

/** A spec that could not be used, with why: its issues, or a message when the spec itself is valid. */
export type Refused = { ok: false; issues: SpecIssue[]; message?: string };

export type DrawFormat = "tree" | "mermaid" | "both";
export type Drawing = {
	ok: true;
	tree?: string;
	mermaid?: string;
	namesChecked: boolean;
	notes: string[];
};

const PLACEHOLDER_NOTE =
	"Registered pipes are drawn as placeholders (one step, ghost): their structure is known only with --registry.";

/** validateSpec over a manifest; a spec that is not even a pipe gets the shape issues of validateSpec. */
function issuesWith(spec: unknown, manifest: RegistryManifest): SpecIssue[] {
	return isPipeSpec(spec)
		? validateSpecWith(spec, manifest)
		: validateSpec(spec, {});
}

/** Every issue of the spec against what the server knows of the registry. */
export function validate(source: Source, spec: unknown): Validation {
	if (source.kind === "none") {
		const names = requiredNames(spec);
		const issues = issuesWith(spec, manifestOfNames(names));
		return {
			valid: issues.length === 0,
			namesChecked: false,
			issues,
			requiredNames: names,
		};
	}
	const issues =
		source.kind === "module"
			? validateSpec(spec, source.registry)
			: issuesWith(spec, source.manifest);
	return { valid: issues.length === 0, namesChecked: true, issues };
}

/** The registry a valid spec is built over: the real one, or ghosts of the names known. */
function buildRegistry(source: Source, spec: unknown): Registry {
	if (source.kind === "module") return source.registry;
	return ghostRegistry(
		source.kind === "manifest"
			? source.manifest
			: manifestOfNames(requiredNames(spec)),
	);
}

/** The tree and the Mermaid diagram of a spec; refused, with its issues, when it does not validate. */
export function draw(
	source: Source,
	spec: unknown,
	format: DrawFormat = "tree",
): Drawing | Refused {
	const { issues, namesChecked } = validate(source, spec);
	if (issues.length > 0 || !isPipeSpec(spec)) return { ok: false, issues };
	const description = pipe
		.fromJSON(spec, buildRegistry(source, spec))
		.describe();
	const ghosts =
		source.kind !== "module" && requiredNames(spec).pipes.length > 0;
	return {
		ok: true,
		...(format === "mermaid" ? {} : { tree: renderTree(description) }),
		...(format === "tree" ? {} : { mermaid: toMermaid(description) }),
		namesChecked,
		notes: ghosts ? [PLACEHOLDER_NOTE] : [],
	};
}

/**
 * The TypeScript declaration of a spec (toTypeScript). Refused with its issues when it does not validate, and
 * with the message of toTypeScript when options.imports misses a name the spec uses.
 */
export function generate(
	source: Source,
	spec: unknown,
	options: CodegenOptions = {},
): { ok: true; code: string } | Refused {
	const { issues } = validate(source, spec);
	if (issues.length > 0 || !isPipeSpec(spec)) return { ok: false, issues };
	try {
		return { ok: true, code: toTypeScript(spec, options) };
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		return { ok: false, issues: [], message: error.message };
	}
}

/** An expression written as text ("$total > 100 && $user.vip") as the JSON tree a spec takes. */
export function readExpr(
	text: string,
): { ok: true; expr: Expr } | { ok: false; message: string } {
	try {
		return { ok: true, expr: parseExpr(text) };
	} catch (error) {
		if (!(error instanceof EsteiraError)) throw error;
		return { ok: false, message: error.message };
	}
}
