/**
 * Serialization of a compiled pipe back to a JSON spec (toJSON): what it cannot express becomes an opaque node.
 * Layer: spec
 */

import type {
	CompiledNode,
	CompiledPipe,
	MapNode,
	NodeKind,
	NodeMap,
	PipeNode,
	StepNode,
	StrategyNode,
	WaitNode,
	WhenNode,
} from "../domain/node";
import { schemaOfValidate, schemasOf } from "../domain/schema";
import { manualVersionOf } from "../domain/version";
import type {
	InlinePipeSpec,
	NodeSpec,
	OpaqueReason,
	OpaqueSpec,
	PipeSpec,
	Registry,
	StageSpec,
	Template,
} from "../types";
import { SPEC_FORMAT } from "./format";
import { schemaNames, tags } from "./tags";

/**
 * The names of a registry by identity: what toJSON({ registry }) falls back on for a function that carries no
 * tag (a pipe declared in TypeScript). The first name of a function wins.
 */
// biome-ignore lint/complexity/noBannedTypes: keyed by function identity, like tags
type Names = Map<Function, string>;

interface Index {
	readonly functions: Names;
	/** registry.schemas by identity. */
	readonly schemas: ReadonlyMap<unknown, string>;
	readonly retryWhen: Names;
	readonly codecs: readonly {
		readonly name: string;
		readonly encode: unknown;
		readonly decode: unknown;
	}[];
}

function namesOf(table: unknown): Names {
	const names: Names = new Map();
	if (typeof table !== "object" || table === null) return names;
	for (const [name, fn] of Object.entries(table))
		if (typeof fn === "function" && !names.has(fn)) names.set(fn, name);
	return names;
}

/** The index of the registry given to toJSON; anything that is not an object with a registry indexes nothing. */
function indexOf(options: unknown): Index {
	const registry =
		typeof options === "object" && options !== null
			? (options as { registry?: Registry }).registry
			: undefined;
	const codecs =
		typeof registry?.codecs === "object" && registry.codecs !== null
			? Object.entries(registry.codecs).map(([name, codec]) => ({
					name,
					encode: codec?.encode,
					decode: codec?.decode,
				}))
			: [];
	return {
		functions: namesOf(registry?.functions),
		schemas: schemaIndex(registry?.schemas),
		retryWhen: namesOf(registry?.retryWhen),
		codecs,
	};
}

function schemaIndex(table: unknown): ReadonlyMap<unknown, string> {
	const names = new Map<unknown, string>();
	if (typeof table !== "object" || table === null) return names;
	for (const [name, schema] of Object.entries(table))
		if (!names.has(schema)) names.set(schema, name);
	return names;
}

/** The registry name of a schema: from the registry of toJSON, else the name the build gave it. */
const schemaName = (ix: Index, schema: object | undefined) =>
	schema === undefined
		? undefined
		: (ix.schemas.get(schema) ?? schemaNames.get(schema));

const opaque = (node: CompiledNode, reason: OpaqueReason): OpaqueSpec => ({
	opaque: node.kind,
	path: node.path,
	reason,
});

function stagesOf(nodes: readonly CompiledNode[], ix: Index): StageSpec[] {
	return nodes.map((node): StageSpec => {
		if (node.kind !== "parallel")
			return Object.fromEntries([[node.name, nodeOf(node, ix)]]);
		return {
			parallel: Object.fromEntries(
				node.stages.map((branch) => [branch.name, nodeOf(branch, ix)]),
			),
			...(node.concurrency !== undefined
				? { concurrency: node.concurrency }
				: {}),
			...(node.settle ? { settle: node.settle } : {}),
			...(node.needs ? { needs: structuredClone(node.needs) } : {}),
		};
	});
}

/**
 * The base spec of a step: a registered use, a value, or the spec of its target pipe. A function with no tag
 * that the registry of toJSON holds is { use: name }: fromJSON calls it with the state and the ctx, as the
 * step does.
 */
function stepBase(node: StepNode, ix: Index): NodeSpec {
	if (node.fn === undefined) {
		return nodeOf(node.target, ix);
	}
	const tag = tags.get(node.fn);
	if (tag?.kind === "use")
		return tag.from !== undefined
			? { use: tag.name, from: tag.from }
			: { use: tag.name };
	if (tag?.kind === "value") return { value: tag.value };
	const name = tag === undefined ? ix.functions.get(node.fn) : undefined;
	if (name !== undefined) return { use: name };
	return opaque(node, "function");
}

function stepOf(node: StepNode, ix: Index): NodeSpec {
	const base = stepBase(node, ix);
	return "opaque" in base
		? base
		: withUndo(node, withPolicy(node, base, ix), ix);
}

/**
 * Adds the undo of a step or a mounted pipe to its spec as { use }; an undo that is not a registered reference
 * makes the node opaque. A function of the registry of toJSON counts only when it declares at most one
 * parameter: fromJSON calls an undo with (output, ctx), not with (output, state, ctx).
 */
function withUndo(
	node: StepNode | PipeNode,
	base: NodeSpec,
	ix: Index,
): NodeSpec {
	if (node.undo === undefined || "opaque" in base) return base;
	const tag = tags.get(node.undo);
	const name =
		tag?.kind === "undo"
			? tag.name
			: tag === undefined && node.undo.length <= 1
				? ix.functions.get(node.undo)
				: undefined;
	if (name === undefined) return opaque(node, "undo");
	return { ...base, undo: { use: name } } as NodeSpec;
}

function pipeOf(node: PipeNode, ix: Index): NodeSpec {
	return withUndo(node, mountOf(node, ix), ix);
}

function mountOf(node: PipeNode, ix: Index): NodeSpec {
	if (node.select === undefined) {
		return {
			pipe: {
				name: node.pipe ?? node.name,
				mode: node.mode,
				stages: stagesOf(node.stages, ix),
			},
		};
	}
	const tag = tags.get(node.select);
	if (tag?.kind !== "select") return opaque(node, "from");
	const ref: string | InlinePipeSpec =
		typeof tag.pipe === "string"
			? tag.pipe
			: {
					name: node.pipe ?? tag.pipe.name,
					...(tag.pipe.mode !== undefined ? { mode: tag.pipe.mode } : {}),
					stages: stagesOf(node.stages, ix),
				};
	return tag.from !== undefined ? { pipe: ref, from: tag.from } : { pipe: ref };
}

function strategyOf(node: StrategyNode, ix: Index): NodeSpec {
	const tag = tags.get(node.selector);
	if (tag?.kind !== "selector") return opaque(node, "selector");
	return {
		strategy: tag.source,
		cases: Object.fromEntries(
			Object.entries(node.cases).map(([name, c]) => [name, nodeOf(c, ix)]),
		),
		...(node.otherwise ? { otherwise: nodeOf(node.otherwise, ix) } : {}),
	};
}

/**
 * { map, run }: the list from its path or expression, and the target at the template path. A map whose
 * selector is a TypeScript function is opaque.
 */
function mapOf(node: MapNode, ix: Index): NodeSpec {
	const tag = tags.get(node.select);
	if (tag?.kind !== "items") return opaque(node, "map");
	const base: Record<string, unknown> = {
		map: tag.source,
		run: nodeOf(node.target, ix),
	};
	if (node.concurrency !== undefined) base.concurrency = node.concurrency;
	if (node.settle) base.settle = true;
	return withPolicy(node, base as NodeSpec, ix);
}

/**
 * { wait: { data?, validate?, deadline? } }: data from its template, validate by its registry name. A wait whose
 * data or validate is a TypeScript function is opaque.
 */
function waitOf(node: WaitNode, ix: Index): NodeSpec {
	if (node.wake) return sleepSpec(node, node.wake);
	const body: { data?: Template; validate?: string; deadline?: number } = {};
	if (node.data) {
		const tag = tags.get(node.data);
		if (tag?.kind !== "value") return opaque(node, "wait");
		body.data = tag.value;
	}
	if (node.validate) {
		const tag = tags.get(node.validate);
		const schema = schemaOfValidate(node.validate);
		const name = schema
			? schemaName(ix, schema)
			: tag?.kind === "use"
				? tag.name
				: tag === undefined
					? ix.functions.get(node.validate)
					: undefined;
		if (name === undefined) return opaque(node, "wait");
		body.validate = name;
	}
	if (node.deadline !== undefined) body.deadline = node.deadline;
	return { wait: body };
}

/** { sleep: { for } } as it is; { sleep: { until } } from its tag, else opaque ("sleep.until"). */
function sleepSpec(
	node: WaitNode,
	wake: NonNullable<WaitNode["wake"]>,
): NodeSpec {
	if ("for" in wake) return { sleep: { for: wake.for } };
	const tag = tags.get(wake.until);
	if (tag?.kind !== "wake") return opaque(node, "sleep.until");
	return { sleep: { until: tag.source } };
}

function whenOf(node: WhenNode, ix: Index): NodeSpec {
	const tag = tags.get(node.predicate);
	if (tag?.kind !== "predicate") return opaque(node, "predicate");
	return { when: tag.source, run: nodeOf(node.target, ix) };
}

/**
 * The spec of a node, by kind. Exhaustive over NodeKind, so a new kind fails to compile until toJSON writes
 * it (or makes it opaque). A parallel group is written by stagesOf as a stage; as a node it is opaque.
 */
const SERIALIZE: {
	readonly [K in NodeKind]: (node: NodeMap[K], ix: Index) => NodeSpec;
} = {
	step: stepOf,
	pipe: pipeOf,
	strategy: strategyOf,
	when: whenOf,
	map: mapOf,
	wait: waitOf,
	parallel: (node) => opaque(node, "function"),
};

function serializerOf<K extends NodeKind>(
	node: NodeMap[K] & { readonly kind: K },
): (node: NodeMap[K], ix: Index) => NodeSpec {
	return SERIALIZE[node.kind];
}

function nodeOf(node: CompiledNode, ix: Index): NodeSpec {
	return serializerOf(node)(node, ix);
}

/**
 * Adds the policy of a step (or of a map) to its spec; a policy JSON cannot express makes the node opaque.
 */
function withPolicy(
	node: StepNode | MapNode,
	base: NodeSpec,
	ix: Index,
): NodeSpec {
	const options = node.options;
	if (!options) return base;
	const out: Record<string, unknown> = { ...base };
	if (options.retry) {
		const { times, delay, when, until } = options.retry;
		if (typeof delay === "function") return opaque(node, "retry.delay");
		let whenName: string | undefined;
		if (when !== undefined) {
			const tag = tags.get(when);
			whenName =
				tag?.kind === "retryWhen"
					? tag.name
					: tag === undefined
						? ix.retryWhen.get(when)
						: undefined;
			if (whenName === undefined) return opaque(node, "retry.when");
		}
		let untilSource: unknown;
		if (until !== undefined) {
			const tag = tags.get(until);
			if (tag?.kind !== "until") return opaque(node, "retry.until");
			untilSource = tag.source;
		}
		out.retry = {
			times,
			...(delay !== undefined ? { delay } : {}),
			...(whenName !== undefined ? { when: whenName } : {}),
			...(untilSource !== undefined ? { until: untilSource } : {}),
		};
	}
	if (options.timeout !== undefined)
		out.timeout = options.timeoutSettle
			? { ms: options.timeout, settle: true }
			: options.timeout;
	if (options.capture !== undefined) {
		if (options.capture !== false) return opaque(node, "capture");
		out.capture = false;
	}
	if (options.encode || options.decode) {
		const tag = options.encode ? tags.get(options.encode) : undefined;
		const name =
			tag?.kind === "codec"
				? tag.name
				: tag === undefined
					? ix.codecs.find(
							(c) => c.encode === options.encode && c.decode === options.decode,
						)?.name
					: undefined;
		if (name === undefined) return opaque(node, "codec");
		out.codec = name;
	}
	if (options.snapshot === false) out.snapshot = false;
	if (options.settle) out.settle = true;
	if ("value" in out && (out.retry !== undefined || out.timeout !== undefined))
		return opaque(node, "function");
	return out as NodeSpec;
}

/**
 * runtime.toJSON: the spec of a compiled pipe, always with mode, and with version when the pipe has a manual
 * one. Never throws: a node that is not a registered reference (a TypeScript function, selector, predicate or
 * from, an unregistered codec, a retry delay or condition given as a function, capture as a function) becomes
 * { opaque, path, reason }. With options.registry, a function, a retry condition or a codec the registry
 * holds is written by its name there even when it was declared in TypeScript; selectors, predicates, map
 * lists and from functions stay opaque (JSON writes them as paths and expressions). Options that are not an
 * object are ignored: JSON.stringify(pipe) calls toJSON with a key.
 * The input and output schemas are written by their name in registry.schemas (that of options.registry, else
 * the one fromJSON built them from); a schema without a name is left out, since a root has no opaque form.
 * The round trip holds for names of the JSON grammar; a step named "parallel" or "a.b" does not make it.
 */
export function toJSON(pipe: CompiledPipe, options?: unknown): PipeSpec {
	const ix = indexOf(options);
	const version = manualVersionOf(pipe);
	const schemas = schemasOf(pipe);
	const input = schemaName(ix, schemas?.input);
	const output = schemaName(ix, schemas?.output);
	return {
		format: SPEC_FORMAT,
		name: pipe.name,
		mode: pipe.mode,
		...(version !== undefined ? { version } : {}),
		...(input !== undefined ? { input } : {}),
		...(output !== undefined ? { output } : {}),
		stages: stagesOf(pipe.root.stages, ix),
	};
}
