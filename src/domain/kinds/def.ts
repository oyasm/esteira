/**
 * The shape of a kind definition: everything the static layers need to know about one node kind, so that
 * describe, version, render and mermaid ask a table instead of switching on `kind`. Execution and JSON
 * are not part of it. Layer: domain (types only).
 */
import type { CompiledNode, Description, NodeFn, NodeKind } from "../node";

/** The keys a kind adds to its description beyond name, kind, path, mode and children. */
export type DescriptionExtras = Pick<Description, "pipe" | "cases" | "policy">;

/** Marks hashed into the version because they change the shape of the snapshot (codec, exclusion). */
export interface StructureMarks {
	codec?: true;
	snapshot?: false;
}

/** How renderTree prints the kind. */
export interface RenderInfo {
	/** Shown in brackets after the name. */
	readonly tag?: string;
	/** Printed instead of the node name. */
	readonly label?: string;
	/** The mode is shown when it differs from the mode of the root pipe. */
	readonly showsMode?: true;
}

/**
 * How toMermaid draws the kind: a plain box, a subgraph, branches that share their entries and exits, a
 * choice diamond with one edge per case, or a gate diamond with "yes" and "no" exits.
 */
export type MermaidShape = "box" | "subgraph" | "branches" | "choice" | "gate";

export interface MermaidInfo {
	readonly shape: MermaidShape;
	/** A child of this kind at the same path is drawn inside this node instead of on its own. */
	readonly absorbs?: NodeKind;
}

export interface KindDef<N extends CompiledNode> {
	/** Children in description order: stages, branches, cases with otherwise last, or the target. */
	children(node: N): readonly CompiledNode[];
	/** The user functions the node holds itself (never called here). */
	functions(node: N): readonly NodeFn<unknown>[];
	describe(node: N): DescriptionExtras;
	structure(node: N): StructureMarks;
	readonly render: RenderInfo;
	readonly mermaid: MermaidInfo;
}
