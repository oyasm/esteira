/**
 * @esteira/mcp: an MCP server for an AI to write esteira pipes as JSON specs (guide, registry, validate, draw,
 * parse_expr, to_typescript) and, when a project is given, to run and inspect them (list, run, resume,
 * snapshot). The executable esteira-mcp serves it over stdio. Layer: mcp
 */
export {
	type ChildOptions,
	type CliResult,
	childCli,
	type RunCli,
} from "./child";
export type { ProjectOptions } from "./project";
export { createServer, type ServerOptions } from "./server";
