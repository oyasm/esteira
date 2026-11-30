/**
 * Server-sent events on the wire: formatting one event, and an incremental parser of the stream that
 * httpTransport reads (fetch + ReadableStream, so it works in Bun and Node without EventSource). Layer: http
 */

/** One event as an SSE frame: a single data line of JSON, then a blank line. */
export function frame(data: unknown): string {
	return `data: ${JSON.stringify(data)}\n\n`;
}

/** A comment frame; clients ignore it, intermediaries see traffic (the heartbeat). */
export const HEARTBEAT = ": heartbeat\n\n";

/**
 * Feeds text chunks, returns the data payloads of the frames completed so far (comments and other fields are
 * dropped). A frame split between two chunks is kept until it is complete.
 */
export function sseParser(): (chunk: string) => string[] {
	let buffer = "";
	return (chunk) => {
		buffer = (buffer + chunk).replace(/\r\n?/g, "\n");
		const frames = buffer.split("\n\n");
		buffer = frames.pop() ?? "";
		const payloads: string[] = [];
		for (const text of frames) {
			const data = text
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).replace(/^ /, ""));
			if (data.length > 0) payloads.push(data.join("\n"));
		}
		return payloads;
	};
}
