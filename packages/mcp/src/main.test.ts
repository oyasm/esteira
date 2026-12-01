import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { textOf } from "./test-client";

const main = join(import.meta.dir, "main.ts");

/** A client of the executable, started with these arguments in the directory of the sources. */
async function start(args: string[]): Promise<Client> {
	const client = new Client({ name: "test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [main, ...args],
			cwd: import.meta.dir,
			stderr: "ignore",
		}),
	);
	return client;
}

describe("esteira-mcp over stdio", () => {
	let client: Client;
	beforeAll(async () => {
		client = await start(["--registry", "fixtures.ts", "--allow-run"]);
	});
	afterAll(() => client.close());

	test("a registry that prints on stdout when imported does not break the protocol", async () => {
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name)).toContain("run");
		const known = await client.callTool({ name: "registry" });
		expect(known.structuredContent).toMatchObject({
			source: "module",
			manifest: { pipes: { totals: { mode: "sync" } } },
		});
	});

	test("runs a pipe of the project through the child", async () => {
		const run = await client.callTool({
			name: "run",
			arguments: { target: "fixtures.ts", pipe: "totals", input: [1, 2] },
		});
		expect(run.structuredContent).toMatchObject({ status: "ok", output: 6 });
	});

	test("a path outside the project is an error of the tool", async () => {
		const refused = await client.callTool({
			name: "list",
			arguments: { target: "/etc/hosts" },
		});
		expect(refused.isError).toBe(true);
		expect(textOf(refused)).toContain("inside the project directory");
	});
});

test("without --allow-run the executable has no project tools", async () => {
	const client = await start([]);
	const { tools } = await client.listTools();
	expect(tools.map((tool) => tool.name)).not.toContain("run");
	await client.close();
});

test("a bad flag or file ends the executable with a message", async () => {
	const child = Bun.spawn([process.execPath, main, "--manifest", "nope.json"], {
		cwd: import.meta.dir,
		stdout: "pipe",
		stderr: "pipe",
	});
	expect(await child.exited).toBe(1);
	expect(await new Response(child.stderr).text()).toContain("esteira-mcp:");
	expect(await new Response(child.stdout).text()).toBe("");
});
