/**
 * Finds the pipes a target holds. A module (.ts, .js, ...) is imported and every export that is a pipe is
 * kept, by export name; a JSON spec is built with pipe.fromJSON over a registry module (its export
 * `registry`, or its default export) or, to draw it without one, over a stub registry whose functions,
 * codecs and retry conditions accept any name. Importing a module runs its top-level code. Layer: cli
 */
import { access, readFile } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { codec, pipe } from "@esteira/core";
import type { RunRecord } from "@esteira/core/durable";
import type { Description } from "@esteira/core/observe";
import type { PipeSpec, Registry } from "@esteira/core/spec";
import { UsageError } from "./io";
import { suggest } from "./suggest";

/** A pipe as the CLI uses it: only what it calls, with loose types (the pipe comes from user code). */
export interface LoadedPipe {
	readonly name: string;
	readonly mode: "async" | "sync";
	describe(): Description;
	// biome-ignore lint/suspicious/noExplicitAny: the input and options of a user pipe are not known here
	start(input: any, options?: any): unknown;
	// biome-ignore lint/suspicious/noExplicitAny: same
	resume(snapshot: any, options?: any): unknown;
	toJSON(options?: { registry?: Registry }): PipeSpec;
}

/** A snapshot as plain data (what onSnapshot gives and --save writes), whatever pipe it is of. */
export type SnapshotData = NonNullable<RunRecord["snapshot"]>;

/** The pipes of a target, by the name the command line uses (export name, or the pipe name of a spec). */
export interface Loaded {
	readonly kind: "module" | "spec";
	readonly pipes: ReadonlyMap<string, LoadedPipe>;
	/** True when a spec was built over the stub registry: it can be drawn, not run. */
	readonly stubbed: boolean;
	/** The `registry` export of a module, when it has one. */
	readonly registry?: Registry;
}

/** True for a value with the shape of an esteira pipe. */
export function isPipe(value: unknown): value is LoadedPipe {
	if (
		value === null ||
		(typeof value !== "object" && typeof value !== "function")
	)
		return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.name === "string" &&
		(v.mode === "async" || v.mode === "sync") &&
		typeof v.describe === "function" &&
		typeof v.toJSON === "function" &&
		typeof v.start === "function" &&
		typeof v.resume === "function"
	);
}

/** The absolute path of a command-line path. */
export const pathOf = (cwd: string, path: string): string =>
	isAbsolute(path) ? path : resolve(cwd, path);

export const isJSON = (path: string) => extname(path).toLowerCase() === ".json";

/** Reads a JSON file, or the JSON text itself; "@file" reads a file. Used by --input, --parent and --signal. */
export async function readJSON(
	cwd: string,
	value: string,
	what: string,
): Promise<unknown> {
	const text = value.startsWith("@")
		? await readText(pathOf(cwd, value.slice(1)), what)
		: value;
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new UsageError(
			(m) => m.notJSON(what, (error as Error).message),
			undefined,
			"json",
		);
	}
}

async function readText(path: string, what: string): Promise<string> {
	try {
		return await readFile(path, "utf8");
	} catch {
		throw new UsageError(
			(m) => m.cannotReadAs(what, path),
			undefined,
			"notFound",
		);
	}
}

/** Reads a snapshot file: plain data with pipe, version, runId, at, state and trail. */
export async function readSnapshot(
	cwd: string,
	file: string,
): Promise<SnapshotData> {
	const data = await readJSON(cwd, `@${file}`, "snapshot");
	const s = data as Record<string, unknown> | null;
	if (
		!s ||
		typeof s !== "object" ||
		typeof s.pipe !== "string" ||
		!Array.isArray(s.trail)
	)
		throw new UsageError((m) => m.notSnapshot(file));
	return data as SnapshotData;
}

/** Imports a module; a missing file is a usage error, an error of the module itself rises as it is. */
async function importModule(
	cwd: string,
	file: string,
): Promise<Record<string, unknown>> {
	const path = pathOf(cwd, file);
	try {
		await access(path);
	} catch {
		throw new UsageError((m) => m.cannotRead(file), undefined, "notFound");
	}
	return (await import(pathToFileURL(path).href)) as Record<string, unknown>;
}

/** The registry a module exports: its `registry` export, or its default export. */
export async function loadRegistry(
	cwd: string,
	file: string,
): Promise<Registry> {
	const mod = await importModule(cwd, file);
	const registry = (mod.registry ?? mod.default) as Registry | undefined;
	if (!registry || typeof registry !== "object")
		throw new UsageError((m) => m.noRegistryExport(file));
	return registry;
}

const anyName = <T>(make: () => T) =>
	new Proxy(
		{},
		{
			get: (_, key) => (typeof key === "string" ? make() : undefined),
			has: (_, key) => typeof key === "string",
			getOwnPropertyDescriptor: (_, key) =>
				typeof key === "string"
					? {
							value: make(),
							enumerable: true,
							configurable: true,
							writable: false,
						}
					: undefined,
		},
	);

/**
 * A registry that accepts every function, codec and retry condition name, so a spec can be drawn without
 * its code. Registered pipes are not stubbed (their structure is not in the spec): pass --registry.
 */
export function stubRegistry(): Registry {
	const fn = () => undefined;
	const identity = codec(
		(x: unknown) => x,
		(x: unknown) => x,
	);
	return {
		functions: anyName(() => fn),
		codecs: anyName(() => identity),
		retryWhen: anyName(() => () => false),
	};
}

/** Reads a spec file. */
export async function readSpec(cwd: string, file: string): Promise<unknown> {
	return readJSON(cwd, `@${file}`, "spec");
}

/** Loads the pipes of a module or of a JSON spec. */
export async function loadTarget(
	cwd: string,
	target: string,
	registryFile?: string,
): Promise<Loaded> {
	if (isJSON(target)) {
		const spec = await readSpec(cwd, target);
		const registry = registryFile
			? await loadRegistry(cwd, registryFile)
			: stubRegistry();
		const built = pipe.fromJSON(
			spec as PipeSpec,
			registry,
		) as unknown as LoadedPipe;
		return {
			kind: "spec",
			pipes: new Map([[built.name, built]]),
			stubbed: !registryFile,
		};
	}
	const mod = await importModule(cwd, target);
	const pipes = new Map<string, LoadedPipe>();
	const seen = new Set<unknown>();
	for (const [key, value] of Object.entries(mod)) {
		if (!isPipe(value) || seen.has(value)) continue;
		seen.add(value);
		pipes.set(key === "default" ? value.name : key, value);
	}
	const registry =
		typeof mod.registry === "object" && mod.registry !== null
			? (mod.registry as Registry)
			: undefined;
	return { kind: "module", pipes, stubbed: false, registry };
}

/** The pipe a command works on: by --pipe (export name or pipe name), or the only one. */
export function selectPipe(
	loaded: Loaded,
	name: string | undefined,
	target: string,
): LoadedPipe {
	const names = [...loaded.pipes.keys()];
	if (names.length === 0) throw new UsageError((m) => m.exportsNoPipe(target));
	if (name === undefined) {
		const [only] = loaded.pipes.values();
		if (names.length === 1 && only) return only;
		throw new UsageError(
			(m) => m.exportsSeveral(target, names.length, names.join(", ")),
			undefined,
			"pickPipe",
		);
	}
	const byKey = loaded.pipes.get(name);
	if (byKey) return byKey;
	const byName = [...loaded.pipes.values()].find((p) => p.name === name);
	if (byName) return byName;
	throw new UsageError(
		(m) => m.hasNoPipe(target, name, names.join(", ")),
		suggest(name, names),
	);
}
