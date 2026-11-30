/**
 * @esteira/core/spec: validation of JSON specs (0.3). pipe.fromJSON(spec, registry) validates a spec and builds the
 * pipe with the public declaration (nodes as object literals): functions, pipes, codecs and retry conditions
 * are referenced by name in the registry; the selector of a strategy, the predicate of a when and the from of
 * a node are paths into the state ("$orders.method"), expressions (parseExpr, domain/expr) or templates made of them. pipe.toJSON() gives the spec back; what it cannot express becomes an opaque node.
 * This entry adds validateSpec, to list every issue of a spec without building it. Layer: spec.
 */

export type { Expr } from "../domain/expr";
export type { PipeSpec, Registry, SpecIssue } from "../types";
export { parseExpr } from "./expr-parse";
export { specSchema } from "./schema";
export { validateSpec } from "./validate";
