/**
 * Where the names of a spec are checked: nothing, a manifest (names, descriptions and schemas, no code) or a
 * real registry (with a manifest of its names). The loaders read a manifest file and import a registry module,
 * as the CLI does (the export "registry", else the default). Layer: mcp
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Registry } from "@esteira/core/spec";
import {
	isRecord,
	type RegistryManifest,
	type SchemaManifest,
} from "@esteira/ui-model";

/** What the server knows about the registry of the project. */
export type Source =
	| { readonly kind: "none" }
	| { readonly kind: "manifest"; readonly manifest: RegistryManifest }
	| {
			readonly kind: "module";
			readonly registry: Registry;
			readonly manifest: RegistryManifest;
			readonly loadedAt: string;
	  };

/** The manifest of a registry, as far as it can be read from it: the names, and the mode of each pipe. */
export function manifestOfRegistry(registry: Registry): RegistryManifest {
	return {
		functions: Object.fromEntries(
			Object.keys(registry.functions ?? {}).map((name) => [name, {}]),
		),
		pipes: Object.fromEntries(
			Object.entries(registry.pipes ?? {}).map(([name, pipe]) => [
				name,
				{ mode: pipe.mode },
			]),
		),
		codecs: Object.keys(registry.codecs ?? {}),
		retryWhen: Object.keys(registry.retryWhen ?? {}),
		schemas: Object.fromEntries(
			Object.entries(registry.schemas ?? {}).map(([name, schema]) => [
				name,
				schemaManifest(schema),
			]),
		),
	};
}

/**
 * What can be read of a Standard Schema: the JSON Schema of its output, when the library implements Standard
 * JSON Schema (`~standard.jsonSchema.output({ target })`); nothing when it does not or when it throws.
 */
export function schemaManifest(schema: unknown): SchemaManifest {
	const props = isRecord(schema) ? schema["~standard"] : undefined;
	const json = isRecord(props) ? props.jsonSchema : undefined;
	const output = isRecord(json) ? json.output : undefined;
	if (typeof output !== "function") return {};
	try {
		const value: unknown = output({ target: "draft-2020-12" });
		return isRecord(value) ? { jsonSchema: value } : {};
	} catch {
		return {};
	}
}

/** A registry wins over a manifest for checking; a manifest given with it describes it. */
export function sourceOf(
	registry: Registry | undefined,
	manifest: RegistryManifest | undefined,
	now: () => Date = () => new Date(),
): Source {
	if (registry !== undefined)
		return {
			kind: "module",
			registry,
			manifest: manifest ?? manifestOfRegistry(registry),
			loadedAt: now().toISOString(),
		};
	return manifest === undefined
		? { kind: "none" }
		: { kind: "manifest", manifest };
}

const isManifest = (value: unknown): value is RegistryManifest =>
	isRecord(value) && isRecord(value.functions);
const isRegistry = (value: unknown): value is Registry => isRecord(value);

/** Reads a RegistryManifest from a JSON file. @throws TypeError when it is not one. */
export async function readManifest(
	cwd: string,
	file: string,
): Promise<RegistryManifest> {
	const value: unknown = JSON.parse(await readFile(resolve(cwd, file), "utf8"));
	if (!isManifest(value))
		throw new TypeError(
			`${file} is not a registry manifest: it needs a "functions" object`,
		);
	return value;
}

/** Imports a module and gives its registry. @throws TypeError when the module exports none. */
export async function importRegistry(
	cwd: string,
	file: string,
): Promise<Registry> {
	const module: unknown = await import(pathToFileURL(resolve(cwd, file)).href);
	const value = isRecord(module)
		? (module.registry ?? module.default)
		: undefined;
	if (!isRegistry(value))
		throw new TypeError(
			`${file} exports no registry: export "registry" or a default object`,
		);
	return value;
}
