/**
 * The names a spec asks of a registry, read from the issues of validateSpec over an empty one: every
 * unknown_* issue points at the name it misses. A manifest of those names (ghosts) lets a spec be checked
 * and drawn when no registry was given. Layer: mcp
 */
import { validateSpec } from "@esteira/core/spec";
import {
	getAt,
	type PipeManifest,
	parsePointer,
	type RegistryManifest,
} from "@esteira/ui-model";

/** The names a spec refers to, by the part of the registry that must hold them. */
export type RequiredNames = {
	functions: string[];
	pipes: string[];
	codecs: string[];
	retryWhen: string[];
	schemas: string[];
};

const GROUP_OF = new Map<string, keyof RequiredNames>([
	["unknown_function", "functions"],
	["unknown_pipe", "pipes"],
	["unknown_codec", "codecs"],
	["unknown_retry_when", "retryWhen"],
	["unknown_schema", "schemas"],
]);

/** Every name the spec refers to (use, undo, wait validate, pipe, codec, retry when), each once. */
export function requiredNames(spec: unknown): RequiredNames {
	const names: RequiredNames = {
		functions: [],
		pipes: [],
		codecs: [],
		retryWhen: [],
		schemas: [],
	};
	for (const issue of validateSpec(spec, {})) {
		const group = GROUP_OF.get(issue.code);
		if (group === undefined) continue;
		const name = getAt(spec, parsePointer(issue.pointer) ?? []);
		if (typeof name === "string" && !names[group].includes(name))
			names[group].push(name);
	}
	return names;
}

// A sync pipe mounts in a pipe of either mode, so a ghost of unknown mode never is a mode_mismatch.
const ghostPipe: PipeManifest = { mode: "sync" };

/** The manifest of a registry that holds exactly those names. */
export function manifestOfNames(names: RequiredNames): RegistryManifest {
	return {
		functions: Object.fromEntries(names.functions.map((name) => [name, {}])),
		pipes: Object.fromEntries(names.pipes.map((name) => [name, ghostPipe])),
		codecs: names.codecs,
		retryWhen: names.retryWhen,
		schemas: Object.fromEntries(names.schemas.map((name) => [name, {}])),
	};
}
