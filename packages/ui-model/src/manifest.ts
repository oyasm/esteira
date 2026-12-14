/**
 * The registry manifest and what it gives the core: a ghost registry (functions that do nothing, with the
 * arity of a registered one) so validateSpec can check a spec in an editor that has no functions.
 * Layer: ui-model
 */
import { codec, pipe } from "@esteira/core";
import {
	type PipeSpec,
	type Registry,
	type SpecIssue,
	validateSpec,
} from "@esteira/core/spec";
import type { RegistryManifest } from "./types";

type Ghosts<T> = { [name: string]: T };

/** A function with the arity of a registered one: (value, ctx). */
const ghostFunction = (_value: unknown, _ctx: unknown): undefined => undefined;
const ghostCodec = codec(
	(value: unknown) => value,
	(data: unknown) => data,
);

/** A Standard Schema that takes any value as it is. */
const ghostSchema = {
	"~standard": {
		version: 1,
		vendor: "esteira-ghost",
		validate: (value: unknown) => ({ value }),
	},
} as const;

function namesOf<T>(
	names: readonly string[] | undefined,
	make: () => T,
): Ghosts<T> {
	return Object.fromEntries((names ?? []).map((name) => [name, make()]));
}

function ghostPipes(
	manifest: RegistryManifest,
): NonNullable<Registry["pipes"]> {
	const step = { ghost: () => undefined };
	return Object.fromEntries(
		Object.entries(manifest.pipes ?? {}).map(([name, entry]) => [
			name,
			entry.mode === "sync" ? pipe.sync(name)(step) : pipe(name)(step),
		]),
	);
}

/** The registry validateSpec reads a spec against when only the manifest is known. */
export function ghostRegistry(manifest: RegistryManifest): Registry {
	return {
		functions: namesOf(Object.keys(manifest.functions), () => ghostFunction),
		pipes: ghostPipes(manifest),
		codecs: namesOf(manifest.codecs, () => ghostCodec),
		retryWhen: namesOf(manifest.retryWhen, () => () => false),
		schemas: namesOf(Object.keys(manifest.schemas ?? {}), () => ghostSchema),
	};
}

/**
 * Every issue of a spec against the registry the manifest describes, with the rules of validateSpec (none
 * is repeated here). A pipe of the manifest cannot be built (its name is not valid): one invalid_registry issue.
 */
export function validateSpecWith(
	spec: PipeSpec,
	manifest: RegistryManifest,
): SpecIssue[] {
	try {
		return validateSpec(spec, ghostRegistry(manifest));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return [{ code: "invalid_registry", pointer: "/registry/pipes", message }];
	}
}
