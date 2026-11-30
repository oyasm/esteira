/**
 * Definition by JSON (0.3). pipe.fromJSON(spec, registry) validates a spec and builds the pipe with the
 * public declaration (nodes as object literals): functions, pipes, codecs and retry conditions are
 * referenced by name in the registry; the selector of a strategy, the predicate of a when and the from of a
 * node are paths into the state ("$orders.method") or templates made of them. There is no expression
 * language. toJSON() gives the spec back; what it cannot express becomes an opaque node.
 * A pipe built from JSON has no static types: its entry, state and output are unknown.
 * Installs runtime.fromJSON and runtime.toJSON when imported.
 */

import { install } from "../runtime";
import { fromJSON } from "./build";
import { toJSON } from "./serialize";

export { InvalidSpec } from "./errors";
export { compileTemplate, parsePath } from "./paths";
export { validateSpec } from "./validate";
export { fromJSON, toJSON };

install({ fromJSON, toJSON });
