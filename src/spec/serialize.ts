import type { CompiledNode, CompiledPipe, StepNode } from "../domain/node";
import type {
	InlinePipeSpec,
	NodeSpec,
	OpaqueReason,
	OpaqueSpec,
	PipeSpec,
	StageSpec,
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
				(node.stages ?? []).map((branch) => [branch.name, nodeOf(branch)]),
			),
			...(node.concurrency !== undefined
				? { concurrency: node.concurrency }
				: {}),
		};
	});
}

function nodeOf(node: CompiledNode): NodeSpec {
	switch (node.kind) {
		case "step": {
			let base: NodeSpec;
			if (node.fn) {
				const tag = tags.get(node.fn);
				if (tag?.kind === "use")
					base =
						tag.from !== undefined
							? { use: tag.name, from: tag.from }
							: { use: tag.name };
				else if (tag?.kind === "value") base = { value: tag.value };
				else return opaque(node, "function");
			} else if (node.target) {
				base = nodeOf(node.target);
				if ("opaque" in base && base.opaque !== undefined) return base;
			} else return opaque(node, "function");
			return withPolicy(node, base);
		}
		case "pipe": {
			if (node.select === undefined) {
				return {
					pipe: {
						name: node.pipe ?? node.name,
						mode: node.mode,
						stages: stagesOf(node.stages ?? []),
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
							stages: stagesOf(node.stages ?? []),
						};
			return tag.from !== undefined
				? { pipe: ref, from: tag.from }
				: { pipe: ref };
		}
		case "strategy": {
			const tag = node.selector ? tags.get(node.selector) : undefined;
			if (tag?.kind !== "selector") return opaque(node, "selector");
			return {
				strategy: tag.path,
				cases: Object.fromEntries(
					Object.entries(node.cases ?? {}).map(([name, c]) => [
						name,
						nodeOf(c),
					]),
				),
				...(node.otherwise ? { otherwise: nodeOf(node.otherwise) } : {}),
			};
		}
		case "when": {
			const tag = node.predicate ? tags.get(node.predicate) : undefined;
			if (tag?.kind !== "predicate") return opaque(node, "predicate");
			const target = nodeOf(node.target);
			return writtenWithThen.has(node.predicate)
				? { when: tag.path, then: target }
				: { when: tag.path, run: target };
		}
		default:
			return opaque(node, "function");
	}
}

/** Adds the policy of a step to the spec of its target; a policy JSON cannot express makes the node opaque. */
function withPolicy(node: StepNode, base: NodeSpec): NodeSpec {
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
	if (options.timeout !== undefined) out.timeout = options.timeout;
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
 * runtime.toJSON: the spec of a compiled pipe, always with mode. Never throws: a node that is not a
 * registered reference (a TypeScript function, selector, predicate or from, an unregistered codec, a
 * retry delay or condition given as a function, capture as a function) becomes { opaque, path, reason }.
 * The round trip holds for names of the JSON grammar; a step named "parallel" or "a.b" does not make it.
 */
export function toJSON(pipe: CompiledPipe): PipeSpec {
	return {
		name: pipe.name,
		mode: pipe.mode,
		stages: stagesOf(pipe.root.stages ?? []),
	};
}
