/**
 * @esteira/editor: a React block editor of esteira JSON specs, on top of @esteira/ui-model. One block per
 * node, an expression builder, live validation by pointer; its only output is the spec. Layer: editor
 */

export { copySpec, downloadSpec, specJSON } from "./output";
export { SpecEditor, type SpecEditorProps } from "./SpecEditor";
