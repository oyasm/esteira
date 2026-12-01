/**
 * A client connected to a server in memory, for the tests of the tools. Layer: mcp (tests)
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, type ServerOptions } from "./server";

/** A connected client of a server with these options; close ends both. */
export async function connect(options: ServerOptions = {}): Promise<Client> {
	const [near, far] = InMemoryTransport.createLinkedPair();
	const server = createServer(options);
	const client = new Client({ name: "test", version: "0" });
	await Promise.all([server.connect(far), client.connect(near)]);
	return client;
}

/** The text of the first content of a tool result. */
export function textOf(result: Record<string, unknown>): string {
	const first = Array.isArray(result.content) ? result.content[0] : undefined;
	return typeof first?.text === "string" ? first.text : "";
}
