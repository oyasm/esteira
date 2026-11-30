/**
 * How the observers draw each node kind: the one place renderTree and toMermaid ask instead of switching on
 * `kind`. Exhaustive over NodeKind, so a new kind fails to compile until it is drawn. Layer: observe.
 */
import type { NodeKind } from "../domain/node";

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

export const OBSERVE_KINDS: {
	readonly [K in NodeKind]: {
		readonly render: RenderInfo;
		readonly mermaid: MermaidInfo;
	};
} = {
	step: { render: {}, mermaid: { shape: "box", absorbs: "pipe" } },
	pipe: {
		render: { tag: "pipe", showsMode: true },
		mermaid: { shape: "subgraph" },
	},
	parallel: { render: { label: "parallel" }, mermaid: { shape: "branches" } },
	strategy: { render: { tag: "strategy" }, mermaid: { shape: "choice" } },
	when: { render: { tag: "when" }, mermaid: { shape: "gate" } },
	map: { render: { tag: "map" }, mermaid: { shape: "box" } },
	wait: { render: { tag: "wait" }, mermaid: { shape: "box" } },
};
