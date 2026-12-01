/**
 * The project tools, registered on a server: list, run, resume and snapshot. They import and run code of the
 * project, so a server has them only when it was given a project. Layer: mcp
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Project } from "./project";
import { attempt } from "./reply";

const target = z
	.string()
	.describe("A module that exports pipes, or a spec.json, inside the project");
const pipe = z
	.string()
	.optional()
	.describe("The pipe to use when the target has more than one");
const registry = z
	.string()
	.optional()
	.describe("The module that exports the registry; needed to run a spec.json");
const snapshot = z
	.string()
	.describe("The path of a snapshot file, as run and resume return it");

/** Registers the project tools over a project. */
export function registerProject(server: McpServer, project: Project): void {
	server.registerTool(
		"list",
		{
			title: "List pipes",
			description:
				"The pipes a module or a spec.json has: key, name, mode and number of stages.",
			inputSchema: { target, registry },
			annotations: { readOnlyHint: false, openWorldHint: true },
		},
		(input) => attempt(() => project.list(input)),
	);
	server.registerTool(
		"run",
		{
			title: "Run a pipe",
			description:
				"Runs a pipe of the project with an input. Answers status (ok, suspended, error), the output, the waits or the error, and the path of the snapshot saved. Runs code of the project, with its side effects.",
			inputSchema: {
				target,
				pipe,
				registry,
				input: z
					.unknown()
					.optional()
					.describe("The entry of the pipe, as JSON"),
				parent: z
					.unknown()
					.optional()
					.describe("The parent state, for a pipe that declares one"),
				runId: z.string().optional(),
				capture: z
					.boolean()
					.optional()
					.describe("Put inputs and outputs in the events"),
			},
			annotations: { readOnlyHint: false, openWorldHint: true },
		},
		(input) => attempt(() => project.run(input)),
	);
	server.registerTool(
		"resume",
		{
			title: "Resume a run",
			description:
				"Resumes a run from a snapshot: completed steps are restored, the rest runs. signals answers waits ({ path: payload }); rerun names paths to run again.",
			inputSchema: {
				target,
				snapshot,
				pipe,
				registry,
				rerun: z.array(z.string()).optional(),
				signals: z.record(z.string(), z.unknown()).optional(),
			},
			annotations: { readOnlyHint: false, openWorldHint: true },
		},
		(input) => attempt(() => project.resume(input)),
	);
	server.registerTool(
		"snapshot",
		{
			title: "Read a snapshot",
			description:
				"What a snapshot holds: pipe, run id, version, status, where it stopped, waits, the paths with a stored output and the trail. state adds the stored values; target adds the tree of the pipe with the status of each step.",
			inputSchema: {
				snapshot,
				state: z.boolean().optional(),
				target: target.optional(),
				pipe,
				registry,
			},
			annotations: { readOnlyHint: false, openWorldHint: true },
		},
		(input) => attempt(() => project.snapshot(input)),
	);
}
