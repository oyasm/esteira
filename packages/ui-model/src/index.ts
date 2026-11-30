/**
 * esteira-ui-model: the model of an esteira editor or dashboard, with no framework. A manifest of the
 * registry, validation and scope for the editor, immutable block operations, the live run tree and the
 * vertical layout. Layer: ui-model
 */
export { blocksOf } from "./layout";
export { liveTree } from "./live";
export { ghostRegistry, validateSpecWith } from "./manifest";
export { scopeAt } from "./scope";
export { selectBlock } from "./select";
export {
	convertToMap,
	setPolicy,
	unwrapParallel,
	wrapInParallel,
} from "./shape-ops";
export { insertStage, moveStage, removeStage, renameStep } from "./stage-ops";
export type {
	Block,
	BlockKind,
	EditResult,
	FunctionManifest,
	JSONSchema,
	LayoutBlock,
	NodeShape,
	NodeSpec,
	ParallelStage,
	PipeManifest,
	PolicyPatch,
	RegistryManifest,
	ScopeEntry,
	StageSpec,
} from "./types";
