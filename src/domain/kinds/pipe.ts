/** Kind definition of a pipe: the root, or a pipe mounted at a node (with an optional from). Layer: domain. */
import type { PipeNode } from "../node";
import type { KindDef } from "./def";

export const pipeKind: KindDef<PipeNode> = {
	children: (node) => node.stages,
	functions: (node) => (node.select ? [node.select] : []),
	describe: (node) =>
		node.path !== "" && node.pipe !== undefined ? { pipe: node.pipe } : {},
	structure: () => ({}),
	render: { tag: "pipe", showsMode: true },
	mermaid: { shape: "subgraph" },
};
