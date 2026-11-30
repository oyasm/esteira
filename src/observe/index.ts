/**
 * esteira/observe: monitoring and drawing of runs. monitor() is an observer that keeps the state of the last
 * runs; renderTree and toMermaid draw a pipe description, optionally with the state of a run. Layer: observe.
 */
export type { Description } from "../domain/node";
export { toMermaid } from "./mermaid";
export { type MonitorNode, monitor, type RunView } from "./monitor";
export { renderTree } from "./render";
