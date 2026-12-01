/**
 * The MCP server of esteira: the authoring tools always, the project tools when a project is given. It is
 * returned unconnected, so a host (or a test) chooses the transport. Layer: mcp
 */
import type { Registry } from "@esteira/core/spec";
import type { RegistryManifest } from "@esteira/ui-model";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createProject, type ProjectOptions } from "./project";
import { sourceOf } from "./registry";
import { registerAuthoring } from "./tools-authoring";
import { registerProject } from "./tools-project";
import { VERSION } from "./version";

/** What createServer takes; with nothing, a server that checks the shape of specs and draws them. */
export interface ServerOptions {
	/** The registry of the project: specs are checked and drawn against it. */
	readonly registry?: Registry;
	/**
	 * The manifest of the registry (names, descriptions, schemas). Alone, it stands for the registry and no
	 * code of the project is needed; with a registry, it describes it.
	 */
	readonly manifest?: RegistryManifest;
	/**
	 * Adds the tools that run code of the project (list, run, resume, snapshot). Leave it out for a server that
	 * only helps to write specs.
	 */
	readonly project?: ProjectOptions;
}

const INSTRUCTIONS =
	"Tools to write Esteira pipes as JSON specs. Read the guide tool first, see the names available with registry, then validate, draw and to_typescript. list, run, resume and snapshot exist only when the server was started with --allow-run.";

/**
 * Creates the MCP server, not yet connected to a transport.
 * @example
 * const server = createServer({ manifest });
 * await server.connect(new StdioServerTransport());
 * @see packages/mcp/README.md
 */
export function createServer(options: ServerOptions = {}): McpServer {
	const server = new McpServer(
		{ name: "esteira", version: VERSION },
		{ instructions: INSTRUCTIONS },
	);
	registerAuthoring(server, sourceOf(options.registry, options.manifest));
	if (options.project !== undefined) {
		const project = createProject(options.project);
		registerProject(server, project);
		// The session directory (the snapshots of the runs) goes with the connection.
		server.server.onclose = () => project.close();
	}
	return server;
}
