/**
 * The authoring tools and resources, registered on a server: guide, schema, registry, validate, draw,
 * parse_expr and to_typescript. None of them runs a pipe or reads the project. Layer: mcp
 */
import { specSchema } from "@esteira/core/spec";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { draw, generate, readExpr, validate } from "./authoring";
import { GUIDE } from "./guide";
import type { Source } from "./registry";
import { data, prose, refusal } from "./reply";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const spec = z
	.record(z.string(), z.unknown())
	.describe("The pipe spec, as a JSON object: { name, mode?, stages }");
const importTable = z
	.record(
		z.string(),
		z.object({ from: z.string(), export: z.string().optional() }),
	)
	.optional();

/** What the server knows of the registry, as the registry tool answers it. */
function registryFacts(source: Source): Record<string, unknown> {
	if (source.kind === "none")
		return {
			source: "none",
			note: "No registry is known: names are not checked, and validate lists the names a spec needs.",
		};
	if (source.kind === "manifest")
		return { source: "manifest", manifest: source.manifest };
	return {
		source: "module",
		manifest: source.manifest,
		loadedAt: source.loadedAt,
	};
}

function registerReference(server: McpServer, source: Source): void {
	server.registerTool(
		"guide",
		{
			title: "Authoring guide",
			description:
				"How to write an Esteira pipe as a JSON spec: node forms, paths, expressions, policies and issue codes. Read it before writing a spec.",
			annotations: READ_ONLY,
		},
		() => prose(GUIDE),
	);
	server.registerTool(
		"schema",
		{
			title: "Spec JSON Schema",
			description:
				"The JSON Schema (draft 2020-12) of the shape of a spec. It does not know names or paths: validate checks those.",
			annotations: READ_ONLY,
		},
		() => data({ schema: specSchema }),
	);
	server.registerTool(
		"registry",
		{
			title: "Registered names",
			description:
				"The functions, pipes, codecs and retry conditions the project registered: the only names a spec may use.",
			annotations: READ_ONLY,
		},
		() => data(registryFacts(source)),
	);
	server.registerResource(
		"guide",
		"esteira://guide",
		{ title: "Authoring guide", mimeType: "text/markdown" },
		(uri) => ({ contents: [{ uri: uri.href, text: GUIDE }] }),
	);
	server.registerResource(
		"spec-schema",
		"esteira://spec-schema",
		{ title: "Spec JSON Schema", mimeType: "application/schema+json" },
		(uri) => ({
			contents: [{ uri: uri.href, text: JSON.stringify(specSchema, null, 2) }],
		}),
	);
}

/** Registers the authoring tools and resources over what is known of the registry. */
export function registerAuthoring(server: McpServer, source: Source): void {
	registerReference(server, source);
	server.registerTool(
		"validate",
		{
			title: "Validate a spec",
			description:
				"Every issue of a spec (code, JSON pointer, message). namesChecked says whether names were looked up in a registry; without one, requiredNames lists the names the spec needs.",
			inputSchema: { spec },
			annotations: READ_ONLY,
		},
		(input) => data(validate(source, input.spec)),
	);
	server.registerTool(
		"draw",
		{
			title: "Draw a spec",
			description:
				"The structure of a valid spec as a text tree, a Mermaid diagram or both. An invalid spec gives its issues.",
			inputSchema: {
				spec,
				format: z.enum(["tree", "mermaid", "both"]).optional(),
			},
			annotations: READ_ONLY,
		},
		(input) => {
			const drawing = draw(source, input.spec, input.format);
			if (!drawing.ok) return refusal({ issues: drawing.issues });
			const text = [drawing.tree, drawing.mermaid, ...drawing.notes]
				.filter((part) => part !== undefined)
				.join("\n\n");
			return prose(text, drawing);
		},
	);
	server.registerTool(
		"parse_expr",
		{
			title: "Parse an expression",
			description:
				'Turns expression text ("$total > 100 && $user.vip") into the JSON tree that when, strategy and map take.',
			inputSchema: { text: z.string() },
			annotations: READ_ONLY,
		},
		(input) => {
			const read = readExpr(input.text);
			return read.ok ? data(read) : refusal(read);
		},
	);
	server.registerTool(
		"to_typescript",
		{
			title: "Generate TypeScript",
			description:
				"The typed TypeScript declaration of a valid spec. imports must say which module exports each registered name the spec uses ({ functions: { name: { from, export? } }, pipes, codecs, retryWhen, schemas }); typeNames names the entry and output types.",
			inputSchema: {
				spec,
				imports: z
					.object({
						functions: importTable,
						pipes: importTable,
						codecs: importTable,
						retryWhen: importTable,
						schemas: importTable,
						types: importTable,
					})
					.optional(),
				typeNames: z
					.object({
						entry: z.string().optional(),
						output: z.string().optional(),
					})
					.optional(),
				exportName: z.string().optional(),
			},
			annotations: READ_ONLY,
		},
		({ spec: given, ...options }) => {
			const generated = generate(source, given, options);
			return generated.ok
				? prose(generated.code, generated)
				: refusal({
						issues: generated.issues,
						...(generated.message === undefined
							? {}
							: { message: generated.message }),
					});
		},
	);
}
