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
import { manualVersionOf } from "../domain/version";
import type {
	InlinePipeSpec,
	NodeSpec,
	OpaqueReason,
	OpaqueSpec,
	PipeSpec,
	StageSpec,
	Template,
} from "../types";
import { tags } from "./tags";

/**
 * Predicates built from a when spec written with the deprecated "then": toJSON writes "then" back for them
 * so that such a spec still round-trips, and "run" for every other when.
 */
// biome-ignore lint/complexity/noBannedTypes: keyed by function identity, like tags
export const writtenWithThen = new WeakSet<Function>();

const opaque = (node: CompiledNode, reason: OpaqueReason): OpaqueSpec => ({
	opaque: node.kind,
	path: node.path,
	reason,
});

function stagesOf(nodes: readonly CompiledNode[]): StageSpec[] {
	return nodes.map((node): StageSpec => {
		if (node.kind !== "parallel")
			return Object.fromEntries([[node.name, nodeOf(node)]]);
		return {
			parallel: Object.fromEntries(
				node.stages.map((branch) => [branch.name, nodeOf(branch)]),
			),
			...(node.concurrency !== undefined
				? { concurrency: node.concurrency }
				: {}),
			...(node.settle ? { settle: node.settle } : {}),
		};
	});
}

/** The base spec of a step: a registered use, a value, or the spec of its target pipe. */
function stepBase(node: StepNode): NodeSpec {
	if (node.fn === undefined) {
		return nodeOf(node.target);
	}
	const tag = tags.get(node.fn);
	if (tag?.kind === "use")
		return tag.from !== undefined
			? { use: tag.name, from: tag.from }
			: { use: tag.name };
	if (tag?.kind === "value") return { value: tag.value };
	return opaque(node, "function");
}

function stepOf(node: StepNode): NodeSpec {
	const base = stepBase(node);
	return "opaque" in base ? base : withUndo(node, withPolicy(node, base));
}

/**
 * Adds the undo of a step or a mounted pipe to its spec as { use }; an undo that is not a registered reference
 * makes the node opaque.
 */
function withUndo(node: StepNode | PipeNode, base: NodeSpec): NodeSpec {
	if (node.undo === undefined || "opaque" in base) return base;
	const tag = tags.get(node.undo);
	if (tag?.kind !== "undo") return opaque(node, "undo");
	return { ...base, undo: { use: tag.name } } as NodeSpec;
}

function pipeOf(node: PipeNode): NodeSpec {
	return withUndo(node, mountOf(node));
}

function mountOf(node: PipeNode): NodeSpec {
	if (node.select === undefined) {
		return {
			pipe: {
				name: node.pipe ?? node.name,
				mode: node.mode,
				stages: stagesOf(node.stages),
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
					stages: stagesOf(node.stages),
				};
	return tag.from !== undefined ? { pipe: ref, from: tag.from } : { pipe: ref };
}

function strategyOf(node: StrategyNode): NodeSpec {
	const tag = tags.get(node.selector);
	if (tag?.kind !== "selector") return opaque(node, "selector");
	return {
		strategy: tag.source,
		cases: Object.fromEntries(
			Object.entries(node.cases).map(([name, c]) => [name, nodeOf(c)]),
		),
		...(node.otherwise ? { otherwise: nodeOf(node.otherwise) } : {}),
	};
}

/**
 * { map, run }: the list from its path or expression, and the target at the template path. A map whose
 * selector is a TypeScript function is opaque.
 */
function mapOf(node: MapNode): NodeSpec {
	const tag = tags.get(node.select);
	if (tag?.kind !== "items") return opaque(node, "map");
	const base: Record<string, unknown> = {
		map: tag.source,
		run: nodeOf(node.target),
	};
	if (node.concurrency !== undefined) base.concurrency = node.concurrency;
	if (node.settle) base.settle = true;
	return withPolicy(node, base as NodeSpec);
}

/**
 * { wait: { data?, validate?, deadline? } }: data from its template, validate by its registry name. A wait whose
 * data or validate is a TypeScript function is opaque.
 */
function waitOf(node: WaitNode): NodeSpec {
	const body: { data?: Template; validate?: string; deadline?: number } = {};
	if (node.data) {
		const tag = tags.get(node.data);
		if (tag?.kind !== "value") return opaque(node, "wait");
		body.data = tag.value;
	}
	if (node.validate) {
		const tag = tags.get(node.validate);
		if (tag?.kind !== "use") return opaque(node, "wait");
		body.validate = tag.name;
	}
	if (node.deadline !== undefined) body.deadline = node.deadline;
	return { wait: body };
}

function whenOf(node: WhenNode): NodeSpec {
	const tag = tags.get(node.predicate);
	if (tag?.kind !== "predicate") return opaque(node, "predicate");
	const target = nodeOf(node.target);
	return writtenWithThen.has(node.predicate)
		? { when: tag.source, then: target }
		: { when: tag.source, run: target };
}

/**
 * The spec of a node, by kind. Exhaustive over NodeKind, so a new kind fails to compile until toJSON writes
 * it (or makes it opaque). A parallel group is written by stagesOf as a stage; as a node it is opaque.
 */
const SERIALIZE: {
	readonly [K in NodeKind]: (node: NodeMap[K]) => NodeSpec;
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
): (node: NodeMap[K]) => NodeSpec {
	return SERIALIZE[node.kind];
}

function nodeOf(node: CompiledNode): NodeSpec {
	return serializerOf(node)(node);
}

/**
 * Adds the policy of a step (or of a map) to its spec; a policy JSON cannot express makes the node opaque.
 */
function withPolicy(node: StepNode | MapNode, base: NodeSpec): NodeSpec {
	const options = node.options;
	if (!options) return base;
	const out: Record<string, unknown> = { ...base };
	if (options.retry) {
		const { times, delay, when } = options.retry;
		if (typeof delay === "function") return opaque(node, "retry.delay");
		let whenName: string | undefined;
		if (when !== undefined) {
			const tag = tags.get(when);
			if (tag?.kind !== "retryWhen") return opaque(node, "retry.when");
			whenName = tag.name;
		}
		out.retry = {
			times,
			...(delay !== undefined ? { delay } : {}),
			...(whenName !== undefined ? { when: whenName } : {}),
		};
	}
	if (options.timeout !== undefined)
		out.timeout = options.settle
			? { ms: options.timeout, settle: true }
			: options.timeout;
	if (options.capture !== undefined) {
		if (options.capture !== false) return opaque(node, "capture");
		out.capture = false;
	}
	if (options.encode || options.decode) {
		const tag = options.encode ? tags.get(options.encode) : undefined;
		if (tag?.kind !== "codec") return opaque(node, "codec");
		out.codec = tag.name;
	}
	if (options.snapshot === false) out.snapshot = false;
	if ("value" in out && (out.retry !== undefined || out.timeout !== undefined))
		return opaque(node, "function");
	return out as NodeSpec;
}

/**
 * runtime.toJSON: the spec of a compiled pipe, always with mode, and with version when the pipe has a manual
 * one. Never throws: a node that is not a
 * registered reference (a TypeScript function, selector, predicate or from, an unregistered codec, a
 * retry delay or condition given as a function, capture as a function) becomes { opaque, path, reason }.
 * The round trip holds for names of the JSON grammar; a step named "parallel" or "a.b" does not make it.
 */
export function toJSON(pipe: CompiledPipe): PipeSpec {
	const version = manualVersionOf(pipe);
	return {
		name: pipe.name,
		mode: pipe.mode,
		...(version !== undefined ? { version } : {}),
		stages: stagesOf(pipe.root.stages),
	};
}
