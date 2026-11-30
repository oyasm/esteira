/**
 * The kind table: one definition per node kind, looked up by `kind` instead of a switch in each layer.
 * Layer: domain.
 */
import type { NodeKind, NodeMap } from "../node";
import type { KindDef } from "./def";
import { mapKind } from "./map";
import { parallelKind } from "./parallel";
import { pipeKind } from "./pipe";
import { stepKind } from "./step";
import { strategyKind } from "./strategy";
import { waitKind } from "./wait";
import { whenKind } from "./when";

export type {
	DescriptionExtras,
	KindDef,
	StructureMarks,
} from "./def";

export const KINDS: { readonly [K in NodeKind]: KindDef<NodeMap[K]> } = {
	step: stepKind,
	pipe: pipeKind,
	parallel: parallelKind,
	strategy: strategyKind,
	when: whenKind,
	map: mapKind,
	wait: waitKind,
};

/** The definition of a node's kind, typed for that node (`kindOf(node).children(node)`). */
export function kindOf<K extends NodeKind>(
	node: NodeMap[K] & { readonly kind: K },
): KindDef<NodeMap[K]> {
	return KINDS[node.kind];
}
