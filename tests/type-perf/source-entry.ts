/**
 * What "esteira" resolves to in source mode: the declaration surface only (pipe, codec and the public types),
 * so the budget measures the cost of declaring pipes and does not grow with the runtime modules that
 * src/index.ts installs (executors, events, snapshots, JSON).
 */
export { codec } from "../../src/declare/nodes";
export { pipe } from "../../src/declare/pipe";
export type * from "../../src/types";
