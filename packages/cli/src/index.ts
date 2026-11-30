/**
 * @esteira/cli: the esteira command as a function, for scripts and tests (`cli(argv, io)`), and the pieces it
 * draws with. The executable is src/main.ts. Layer: cli
 */
export { cli, USAGE } from "./cli";
export { type DrawOptions, mermaidLiveLink, mermaidPage } from "./draw";
export type { Io } from "./io";
export { snapshotView } from "./view";
