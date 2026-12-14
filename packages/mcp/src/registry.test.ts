import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manifest, registry } from "./fixtures";
import {
	importRegistry,
	manifestOfRegistry,
	readManifest,
	sourceOf,
} from "./registry";

let dir: string;
beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "esteira-mcp-registry-"));
	await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
	await writeFile(join(dir, "list.json"), "[]");
	await writeFile(join(dir, "empty.mjs"), "export const other = 1;\n");
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("sourceOf", () => {
	const now = () => new Date(0);

	test("nothing, a manifest alone, a registry alone", () => {
		expect(sourceOf(undefined, undefined)).toEqual({ kind: "none" });
		expect(sourceOf(undefined, manifest)).toEqual({
			kind: "manifest",
			manifest,
		});
		expect(sourceOf(registry, undefined, now)).toEqual({
			kind: "module",
			registry,
			manifest: manifestOfRegistry(registry),
			loadedAt: "1970-01-01T00:00:00.000Z",
		});
	});

	test("a manifest given with a registry describes it", () => {
		const source = sourceOf(registry, manifest, now);
		expect(source.kind).toBe("module");
		expect(source.kind === "module" && source.manifest).toBe(manifest);
	});
});

test("manifestOfRegistry lists the names and the mode of each pipe", () => {
	expect(manifestOfRegistry(registry)).toEqual({
		functions: { double: {}, inc: {}, decision: {} },
		pipes: { totals: { mode: "sync" } },
		codecs: [],
		retryWhen: ["transient"],
		schemas: {},
	});
	expect(manifestOfRegistry({})).toEqual({
		functions: {},
		pipes: {},
		codecs: [],
		retryWhen: [],
		schemas: {},
	});
});

describe("loading from files", () => {
	test("readManifest reads a manifest and refuses another JSON", async () => {
		expect(await readManifest(dir, "manifest.json")).toEqual(manifest);
		expect(readManifest(dir, "list.json")).rejects.toThrow(
			"list.json is not a registry manifest",
		);
	});

	test("importRegistry takes the export registry and refuses a module without one", async () => {
		const loaded = await importRegistry(import.meta.dir, "fixtures.ts");
		expect(Object.keys(loaded.functions ?? {})).toEqual([
			"double",
			"inc",
			"decision",
		]);
		expect(importRegistry(dir, "empty.mjs")).rejects.toThrow(
			"empty.mjs exports no registry",
		);
	});
});

describe("schemas in the manifest", () => {
	test("a Standard Schema with Standard JSON Schema gives its JSON Schema", async () => {
		const { z } = await import("zod");
		const order = z.object({ id: z.number() });
		const manifest = manifestOfRegistry({ schemas: { order } });
		expect(manifest.schemas?.order?.jsonSchema).toMatchObject({
			type: "object",
			properties: { id: { type: "number" } },
			required: ["id"],
		});
	});

	test("a schema that cannot tell its JSON Schema is listed by name", () => {
		const bare = {
			"~standard": {
				version: 1 as const,
				vendor: "bare",
				validate: (value: unknown) => ({ value }),
			},
		};
		expect(manifestOfRegistry({ schemas: { bare } }).schemas).toEqual({
			bare: {},
		});
	});
});
