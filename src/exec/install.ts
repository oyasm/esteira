/**
 * Installs execute and executeSync in the runtime when imported (src/index.ts imports it), until the late
 * binding of runtime.ts gives way to direct imports. Layer: exec.
 */
import { install } from "../runtime";
import { execute } from "./driver-async";
import { executeSync } from "./driver-sync";

install({ execute, executeSync });
