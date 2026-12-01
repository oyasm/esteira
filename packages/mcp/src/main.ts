#!/usr/bin/env bun
/**
 * The esteira-mcp executable: serves the MCP server over stdio. Called again by itself with __cli, it runs
 * one esteira command as a child and answers in a marked line (child.ts). stdout belongs to the protocol, so
 * console.log, info and debug go to stderr before any code of the project is imported. Layer: mcp
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { answerCli, CHILD_COMMAND, childCli, NONCE_ENV } from "./child";
import { importRegistry, readManifest } from "./registry";
import { createServer } from "./server";

const USAGE = `esteira-mcp: the MCP server of esteira, over stdio

Usage: esteira-mcp [--manifest <file.json>] [--registry <module>] [--allow-run] [--cwd <dir>] [--timeout <ms>]

  --manifest <file>   a RegistryManifest (names, descriptions, schemas); no code of the project is run
  --registry <module> a module that exports the registry; it is imported when the server starts
  --allow-run         adds list, run, resume and snapshot, which import and run code of the project
  --cwd <dir>         the project directory (default: the current one)
  --timeout <ms>      how long a run may take (default: 120000)
`;

async function serve(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		strict: true,
		options: {
			manifest: { type: "string" },
			registry: { type: "string" },
			"allow-run": { type: "boolean" },
			cwd: { type: "string" },
			timeout: { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	});
	if (values.help) {
		process.stdout.write(USAGE);
		return;
	}
	console.log =
		console.info =
		console.debug =
			(...parts: unknown[]) => console.error(...parts);
	const cwd = values.cwd ?? process.cwd();
	const timeoutMs =
		values.timeout === undefined ? undefined : Number(values.timeout);
	if (timeoutMs !== undefined && !(timeoutMs > 0))
		throw new TypeError("--timeout takes a number of ms above zero");
	const server = createServer({
		...(values.registry === undefined
			? {}
			: { registry: await importRegistry(cwd, values.registry) }),
		...(values.manifest === undefined
			? {}
			: { manifest: await readManifest(cwd, values.manifest) }),
		...(values["allow-run"]
			? {
					project: {
						cwd,
						runCli: childCli({
							entry: fileURLToPath(import.meta.url),
							cwd,
							...(timeoutMs === undefined ? {} : { timeoutMs }),
						}),
					},
				}
			: {}),
	});
	await server.connect(new StdioServerTransport());
	// The client is gone when stdin ends or the process is told to stop: the session directory goes with it.
	const end = () => void server.close().finally(() => process.exit(0));
	process.stdin.once("close", end);
	process.once("SIGINT", end);
	process.once("SIGTERM", end);
}

if (process.argv[2] === CHILD_COMMAND) {
	const line = await answerCli(
		process.argv.slice(3),
		process.env[NONCE_ENV] ?? "",
		process.cwd(),
	);
	// The project may have left timers or handles open: the answer is written, then the child ends.
	process.stdout.write(line, () => process.exit(0));
} else {
	try {
		await serve(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(
			`esteira-mcp: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	}
}
