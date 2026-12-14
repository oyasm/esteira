/**
 * @esteira/ui-model: the model of an esteira editor or dashboard, with no framework. A manifest of the
 * registry, validation and scope for the editor, immutable block operations, the live run tree and the
 * vertical layout. Layer: ui-model
 */
export {
	addBranch,
	removeBranch,
	renameCase,
	replaceNode,
	setNeeds,
} from "./block-ops";
export { freeStepName, setAt } from "./edit";
export { isPipeSpec } from "./guards";
export { blocksOf } from "./layout";
export { liveTree } from "./live";
export { ghostRegistry, validateSpecWith } from "./manifest";
export {
	childPointer,
	getAt,
	isRecord,
	parsePointer,
	updateAt,
} from "./pointer";
export { policyKeysOf } from "./policy";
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
	PolicyKey,
	PolicyPatch,
	RegistryManifest,
	SchemaManifest,
	ScopeEntry,
	StageSpec,
} from "./types";
