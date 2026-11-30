/**
 * Blocks of a spec: what each key of a node means and how a JSON Pointer reaches a block (a pipe, a stage, a
 * parallel stage or a node). Layer: ui-model
 */
import { child, getAt, isRecord, parsePointer } from "./pointer";
import type { Block, BlockKind, NodeShape } from "./types";

const SHAPES: readonly NodeShape[] = [
	"use",
	"pipe",
	"strategy",
	"when",
	"value",
	"map",
	"wait",
	"opaque",
];

/** Which shape a node has: the first of its keys that names one. */
export function shapeOf(node: unknown): NodeShape | undefined {
	return isRecord(node)
		? SHAPES.find((shape) => Object.hasOwn(node, shape))
		: undefined;
}

export const isParallel = (stage: unknown): boolean =>
	isRecord(stage) &&
	Object.hasOwn(stage, "parallel") &&
	isRecord(stage.parallel);

/** A step of a descent: the block reached, how many tokens it took and the key it went through. */
export interface Step {
	readonly value: unknown;
	readonly kind: BlockKind;
	readonly used: number;
	/** "stages", "name", "parallel", "run", "then", "cases", "otherwise" or "pipe". */
	readonly via: string;
}

/** A position in a spec: a value and what it is. */
export interface Cursor {
	readonly value: unknown;
	readonly kind: BlockKind;
}

function intoPipe(
	value: unknown,
	tokens: readonly string[],
	at: number,
): Step | undefined {
	if (tokens[at] !== "stages") return undefined;
	const stage = child(child(value, "stages"), tokens[at + 1]);
	if (stage === undefined) return undefined;
	return {
		value: stage,
		kind: isParallel(stage) ? "parallel" : "stage",
		used: 2,
		via: "stages",
	};
}

function nodeStep(node: unknown, used: number, via: string): Step | undefined {
	const kind = shapeOf(node);
	return kind === undefined ? undefined : { value: node, kind, used, via };
}

function intoNode(
	value: unknown,
	tokens: readonly string[],
	at: number,
): Step | undefined {
	const key = tokens[at];
	if (key === "pipe") {
		const inline = child(value, "pipe");
		return isRecord(inline)
			? { value: inline, kind: "root", used: 1, via: "pipe" }
			: undefined;
	}
	if (key === "cases")
		return nodeStep(child(child(value, "cases"), tokens[at + 1]), 2, key);
	if (key === "run" || key === "then" || key === "otherwise")
		return nodeStep(child(value, key), 1, key);
	return undefined;
}

/** The block one step down from a block, reading tokens from `at`; undefined when the tokens do not name one. */
export function stepInto(
	from: Cursor,
	tokens: readonly string[],
	at: number,
): Step | undefined {
	switch (from.kind) {
		case "root":
			return intoPipe(from.value, tokens, at);
		case "stage":
			return nodeStep(child(from.value, tokens[at]), 1, "name");
		case "parallel":
			return tokens[at] === "parallel"
				? nodeStep(
						child(child(from.value, "parallel"), tokens[at + 1]),
						2,
						"parallel",
					)
				: undefined;
		default:
			return intoNode(from.value, tokens, at);
	}
}

/** The block a JSON Pointer selects; undefined when it points at nothing, or at something that is not a block. */
export function selectBlock(spec: unknown, pointer: string): Block | undefined {
	const tokens = parsePointer(pointer);
	if (tokens === undefined) return undefined;
	let current: Cursor = { value: spec, kind: "root" };
	for (let at = 0; at < tokens.length; ) {
		const step = stepInto(current, tokens, at);
		if (step === undefined) return undefined;
		current = step;
		at += step.used;
	}
	return { pointer, kind: current.kind, value: getAt(spec, tokens) };
}
