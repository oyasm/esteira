import { describe, expect, test } from "bun:test";
import { manifest, registry, spec } from "./fixtures";
import { GUIDE } from "./guide";
import { connect, textOf } from "./test-client";
import { VERSION } from "./version";

const AUTHORING = [
	"draw",
	"guide",
	"parse_expr",
	"registry",
	"schema",
	"to_typescript",
	"validate",
];
const PROJECT = ["list", "resume", "run", "snapshot"];
const names = async (client: Awaited<ReturnType<typeof connect>>) =>
	(await client.listTools()).tools.map((tool) => tool.name).sort();
const neverRun = () => Promise.reject(new Error("not run"));

describe("the server", () => {
	test("reports its name and version, and has only the authoring tools by default", async () => {
		const client = await connect();
		expect(client.getServerVersion()).toMatchObject({
			name: "esteira",
			version: VERSION,
		});
		expect(await names(client)).toEqual(AUTHORING);
		await client.close();
	});

	test("has the project tools when a project is given", async () => {
		const client = await connect({
			project: { cwd: import.meta.dir, runCli: neverRun },
		});
		expect(await names(client)).toEqual([...AUTHORING, ...PROJECT].sort());
		await client.close();
	});

	test("serves the guide and the schema as resources", async () => {
		const client = await connect();
		const { resources } = await client.listResources();
		expect(resources.map((resource) => resource.uri).sort()).toEqual([
			"esteira://guide",
			"esteira://spec-schema",
		]);
		const guide = await client.readResource({ uri: "esteira://guide" });
		expect(guide.contents[0]).toMatchObject({ text: GUIDE });
		await client.close();
	});
});

describe("authoring tools", () => {
	test("guide is the guide; schema is the JSON Schema of a spec", async () => {
		const client = await connect();
		expect(textOf(await client.callTool({ name: "guide" }))).toBe(GUIDE);
		const schema = await client.callTool({ name: "schema" });
		expect(schema.structuredContent).toMatchObject({
			schema: { type: "object" },
		});
		await client.close();
	});

	test("registry says what is known: nothing, a manifest, a module", async () => {
		const bare = await connect();
		expect(
			(await bare.callTool({ name: "registry" })).structuredContent,
		).toMatchObject({ source: "none" });
		const described = await connect({ manifest });
		expect(
			(await described.callTool({ name: "registry" })).structuredContent,
		).toEqual({ source: "manifest", manifest });
		const loaded = await connect({ registry });
		expect(
			(await loaded.callTool({ name: "registry" })).structuredContent,
		).toMatchObject({
			source: "module",
			manifest: { retryWhen: ["transient"] },
			loadedAt: expect.any(String),
		});
		await Promise.all([bare.close(), described.close(), loaded.close()]);
	});

	test("validate answers the issues, structured and as the same JSON in text", async () => {
		const client = await connect({ registry });
		const ok = await client.callTool({ name: "validate", arguments: { spec } });
		expect(ok.structuredContent).toEqual({
			valid: true,
			namesChecked: true,
			issues: [],
		});
		expect(JSON.parse(textOf(ok))).toEqual(ok.structuredContent);
		const wrong = await client.callTool({
			name: "validate",
			arguments: { spec: { name: "x", stages: [{ a: { use: "nope" } }] } },
		});
		expect(wrong.isError).toBeUndefined();
		expect(wrong.structuredContent).toMatchObject({
			valid: false,
			issues: [{ code: "unknown_function", pointer: "/stages/0/a/use" }],
		});
		await client.close();
	});

	test("draw gives the drawing as text; an invalid spec is an error with its issues", async () => {
		const client = await connect({ registry });
		const drawn = await client.callTool({
			name: "draw",
			arguments: { spec, format: "both" },
		});
		expect(textOf(drawn)).toContain("twice");
		expect(textOf(drawn)).toContain("flowchart");
		const refused = await client.callTool({
			name: "draw",
			arguments: { spec: { name: "x", stages: [{ a: { use: "nope" } }] } },
		});
		expect(refused.isError).toBe(true);
		expect(refused.structuredContent).toMatchObject({
			issues: [{ code: "unknown_function" }],
		});
		await client.close();
	});

	test("parse_expr gives the tree, or an error with the message", async () => {
		const client = await connect();
		const read = await client.callTool({
			name: "parse_expr",
			arguments: { text: "$a == 1" },
		});
		expect(read.structuredContent).toEqual({
			ok: true,
			expr: { eq: ["$a", 1] },
		});
		const bad = await client.callTool({
			name: "parse_expr",
			arguments: { text: "$a ==" },
		});
		expect(bad.isError).toBe(true);
		await client.close();
	});

	test("to_typescript gives the code, or says which import is missing", async () => {
		const client = await connect();
		const small = { name: "one", stages: [{ a: { use: "f" } }] };
		const code = await client.callTool({
			name: "to_typescript",
			arguments: {
				spec: small,
				imports: { functions: { f: { from: "./f" } } },
			},
		});
		expect(textOf(code)).toContain('from "./f"');
		const missing = await client.callTool({
			name: "to_typescript",
			arguments: { spec: small },
		});
		expect(missing.isError).toBe(true);
		expect(missing.structuredContent).toMatchObject({
			message: expect.stringContaining('functions "f"'),
		});
		await client.close();
	});
});
