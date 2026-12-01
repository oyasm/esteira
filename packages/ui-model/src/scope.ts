/**
 * What a block can read: the paths in scope at a JSON Pointer (the input, the steps before it, the parent,
 * the item of a map), with the JSON Schema of each step the manifest knows. For an editor's autocomplete.
 * Layer: ui-model
 */
import type { PipeSpec } from "@esteira/core/spec";
import { ancestorsOf, needsOf, stageNames } from "./edit";
import { child, isRecord, parsePointer } from "./pointer";
import { type Cursor, shapeOf, stepInto } from "./select";
import type {
	JSONSchema,
	RegistryManifest,
	ScopeEntry,
	StageSpec,
} from "./types";

/** An entry before its path is written: the path without its "$". */
interface Entry {
	readonly path: string;
	readonly origin: ScopeEntry["origin"];
	readonly schema?: JSONSchema;
}

const BASE: readonly Entry[] = [
	{ path: "input", origin: "input" },
	{ path: "parent", origin: "parent" },
];
const MAX_DEPTH = 3;

/** What a node gives, as far as the manifest says: a function's output, a map's list, a when's run. */
function outputOf(
	node: unknown,
	manifest: RegistryManifest,
): JSONSchema | undefined {
	if (!isRecord(node)) return undefined;
	switch (shapeOf(node)) {
		case "use":
			return typeof node.use === "string"
				? manifest.functions[node.use]?.output
				: undefined;
		case "map": {
			const items = outputOf(node.run, manifest);
			return items ? { type: "array", items } : undefined;
		}
		case "when":
			return outputOf(node.run, manifest);
		default:
			return undefined;
	}
}

function stepsOf(
	stages: readonly StageSpec[],
	manifest: RegistryManifest,
): Entry[] {
	return stages.flatMap((stage) =>
		stageNames(stage).map((name): Entry => {
			const node = isRecord(stage.parallel)
				? child(stage.parallel, name)
				: child(stage, name);
			const schema = outputOf(node, manifest);
			return schema
				? { path: name, origin: "step", schema }
				: { path: name, origin: "step" };
		}),
	);
}

/** Inside a map item or an inline pipe: a new input and parent, and the outer scope below $parent. */
function nested(outer: readonly Entry[], input: ScopeEntry["origin"]): Entry[] {
	const reachable = outer.filter((entry) => entry.path !== "parent");
	return [
		{ path: "input", origin: input },
		{ path: "parent", origin: "parent" },
		...reachable.map((entry) => ({ ...entry, path: `parent.${entry.path}` })),
	];
}

function properties(schema: JSONSchema | undefined): [string, JSONSchema][] {
	const found = schema?.properties;
	if (!isRecord(found)) return [];
	return Object.entries(found).filter((pair): pair is [string, JSONSchema] =>
		isRecord(pair[1]),
	);
}

/** The entry and the fields of its schema, down to a few levels. */
function expand(entry: Entry, depth = 0): ScopeEntry[] {
	const own: ScopeEntry = entry.schema
		? { path: `$${entry.path}`, origin: entry.origin, schema: entry.schema }
		: { path: `$${entry.path}`, origin: entry.origin };
	if (depth >= MAX_DEPTH) return [own];
	const fields = properties(entry.schema).flatMap(([key, schema]) =>
		expand(
			{ path: `${entry.path}.${key}`, origin: entry.origin, schema },
			depth + 1,
		),
	);
	return [own, ...fields];
}

interface Walk {
	/** What the pipe being walked sees at its start. */
	base: readonly Entry[];
	scope: readonly Entry[];
}

function enter(
	walk: Walk,
	from: Cursor,
	via: string,
	index: string | undefined,
	manifest: RegistryManifest,
): Walk {
	if (
		via === "stages" &&
		isRecord(from.value) &&
		Array.isArray(from.value.stages)
	) {
		const before = from.value.stages.slice(0, Number(index));
		return {
			base: walk.base,
			scope: [...walk.base, ...stepsOf(before, manifest)],
		};
	}
	if (
		via === "parallel" &&
		isRecord(from.value) &&
		isRecord(from.value.parallel)
	) {
		const group = from.value.parallel;
		const needs = needsOf(from.value as never);
		const name = index === undefined ? "" : index;
		const steps = [...ancestorsOf(name, needs)].map((ancestor): Entry => {
			const schema = outputOf(child(group, ancestor), manifest);
			return schema
				? { path: ancestor, origin: "step", schema }
				: { path: ancestor, origin: "step" };
		});
		return { base: walk.base, scope: [...walk.scope, ...steps] };
	}
	if (via === "run" && shapeOf(from.value) === "map") {
		const scope = nested(walk.scope, "item");
		return { base: walk.base, scope };
	}
	if (via === "pipe") {
		const scope = nested(walk.scope, "input");
		return { base: scope, scope };
	}
	return walk;
}

/**
 * The paths the block at pointer can read: the input, the parent, the steps before it (with their output
 * schema when the manifest has one) and, in a map's run, the item. A pointer into a field of a block gives
 * the scope of that block; one that points at nothing gives the scope of the pipe.
 * @example
 * scopeAt(spec, "/stages/2/charge", manifest).map((entry) => entry.path); // ["$input", "$parent", "$user", ...]
 */
export function scopeAt(
	spec: PipeSpec,
	pointer: string,
	manifest: RegistryManifest,
): ScopeEntry[] {
	const tokens = parsePointer(pointer);
	let walk: Walk = { base: BASE, scope: BASE };
	let current: Cursor = { value: spec, kind: "root" };
	for (let at = 0; tokens && at < tokens.length; ) {
		const step = stepInto(current, tokens, at);
		if (step === undefined) break;
		walk = enter(walk, current, step.via, tokens[at + 1], manifest);
		current = step;
		at += step.used;
	}
	return walk.scope.flatMap((entry) => expand(entry));
}
