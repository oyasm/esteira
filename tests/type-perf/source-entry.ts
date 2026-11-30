/**
 * What "@esteira/core" resolves to in source mode: the declaration surface only (pipe, codec and the public types),
 * so the budget measures the cost of declaring pipes and does not grow with the runtime modules that
 * src/compose.ts wires in (executors, events, snapshots, JSON). Only type-checked, never run: `pipe` is
 * declared with its public type instead of being built by the composition root.
 */
import type { PipeFactory } from "../../src/types";

export { codec } from "../../src/declare/nodes";
export declare const pipe: PipeFactory;
export type * from "../../src/types";
