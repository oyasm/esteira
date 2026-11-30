/**
 * The vertical layout of a spec: one flat list of blocks for the column an editor draws, with a depth for
 * what is inside something and a lane for the branches of a parallel stage and the cases of a strategy.
 * Layer: ui-model
 */
import type { PipeSpec } from "esteira/spec";
import { childPointer as child, isRecord } from "./pointer";
import { isParallel, shapeOf } from "./select";
import type { BlockKind, LayoutBlock } from "./types";

type Position = { depth: number; lane?: string };

function block(
	pointer: string,
	kind: BlockKind,
	label: string,
	at: Position,
): LayoutBlock {
	return at.lane === undefined
		? { pointer, kind, depth: at.depth, label }
		: { pointer, kind, depth: at.depth, label, lane: at.lane };
}

/** What a node without a name of its own says about itself. */
function describeNode(node: Record<string, unknown>): string {
	const shape = shapeOf(node) ?? "node";
	const target = shape === "use" || shape === "pipe" ? node[shape] : undefined;
	return typeof target === "string" ? `${shape} ${target}` : shape;
}

function lanes(
	node: Record<string, unknown>,
	pointer: string,
	depth: number,
): LayoutBlock[] {
	const cases = isRecord(node.cases) ? Object.entries(node.cases) : [];
	const out = cases.flatMap(([key, body]) =>
		nodeBlocks(body, child(child(pointer, "cases"), key), "", {
			depth,
			lane: key,
		}),
	);
	return node.otherwise === undefined
		? out
		: [
				...out,
				...nodeBlocks(node.otherwise, child(pointer, "otherwise"), "", {
					depth,
					lane: "otherwise",
				}),
			];
}

function inner(
	node: Record<string, unknown>,
	pointer: string,
	depth: number,
): LayoutBlock[] {
	switch (shapeOf(node)) {
		case "strategy":
			return lanes(node, pointer, depth);
		case "when":
		case "map": {
			const key = node.run === undefined ? "then" : "run";
			return nodeBlocks(node[key], child(pointer, key), "", { depth });
		}
		case "pipe":
			return isRecord(node.pipe)
				? stagesOf(node.pipe, child(pointer, "pipe"), depth)
				: [];
		default:
			return [];
	}
}

function nodeBlocks(
	node: unknown,
	pointer: string,
	name: string,
	at: Position,
): LayoutBlock[] {
	if (!isRecord(node)) return [];
	const kind = shapeOf(node) ?? "opaque";
	const label = name === "" ? describeNode(node) : name;
	return [
		block(pointer, kind, label, at),
		...inner(node, pointer, at.depth + 1),
	];
}

function stageBlocks(
	stage: Record<string, unknown>,
	pointer: string,
	depth: number,
): LayoutBlock[] {
	if (isParallel(stage) && isRecord(stage.parallel)) {
		const branches = Object.entries(stage.parallel).flatMap(([name, node]) =>
			nodeBlocks(node, child(child(pointer, "parallel"), name), name, {
				depth: depth + 1,
				lane: name,
			}),
		);
		return [block(pointer, "parallel", "parallel", { depth }), ...branches];
	}
	return Object.entries(stage).flatMap(([name, node]) =>
		nodeBlocks(node, child(pointer, name), name, { depth }),
	);
}

function stagesOf(
	pipe: { readonly stages?: unknown },
	pointer: string,
	depth: number,
): LayoutBlock[] {
	const stages = Array.isArray(pipe.stages) ? pipe.stages : [];
	return stages.flatMap((stage, index) =>
		isRecord(stage)
			? stageBlocks(stage, child(child(pointer, "stages"), index), depth)
			: [],
	);
}

/**
 * The blocks of the spec in drawing order. A single step is one block (its name as label); a parallel
 * stage is one block followed by its branches, one lane each; a strategy is followed by its cases, one
 * lane each; the run of a when or a map and the stages of an inline pipe sit one level deeper.
 */
export function blocksOf(spec: PipeSpec): LayoutBlock[] {
	return stagesOf(spec, "", 0);
}
