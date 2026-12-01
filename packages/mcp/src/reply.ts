/**
 * The results the tools give: an object goes out as structured content and as the same JSON in text (for
 * clients that read only text); what already is text (a guide, a tree, code) goes out as it is. Layer: mcp
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

type Data = Record<string, unknown>;

/** An object, structured and as JSON text. */
export const data = (value: Data): CallToolResult => ({
	content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
	structuredContent: value,
});

/** Text as it is, with the object it came from when there is one. */
export const prose = (text: string, value?: Data): CallToolResult => ({
	content: [{ type: "text", text }],
	...(value === undefined ? {} : { structuredContent: value }),
});

/** An object that says why the tool could not do what was asked. */
export const refusal = (value: Data): CallToolResult => ({
	...data(value),
	isError: true,
});

/** The result of a tool that may throw: what it throws is a refusal with its message. */
export async function attempt(
	run: () => Promise<Data>,
): Promise<CallToolResult> {
	try {
		return data(await run());
	} catch (error) {
		return refusal({
			message: error instanceof Error ? error.message : String(error),
		});
	}
}
