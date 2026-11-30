/**
 * The server side: fetchHandler turns an engine into a function from Request to Response, with standard Web
 * APIs only, so Bun.serve, Deno, Cloudflare and frameworks that take a fetch handler can mount it.
 * Layer: http
 */
import { frame, HEARTBEAT } from "./sse";
import { errorReply, statusOf } from "./status";
import type { Command, Engine, EventFilter, Reply } from "./types";

/** Options of fetchHandler. */
export interface FetchHandlerOptions {
	/** Prefix of the routes, such as "/esteira" (default ""): the handler answers {basePath}/commands and {basePath}/events. */
	basePath?: string;
	/** Largest body of a command, in bytes (default 1 MiB); a bigger one is answered 413. */
	maxBodyBytes?: number;
	/** Milliseconds between heartbeat comments on an events stream (default 15000). */
	heartbeatMs?: number;
}

const COMMANDS = new Set([
	"start",
	"signal",
	"retry",
	"cancel",
	"get",
	"list",
	"history",
	"describe",
	"spec",
]);

const json = (reply: Reply, status = statusOf(reply)): Response =>
	Response.json(reply, { status });

const failure = (status: number, name: string, message: string): Response =>
	json(errorReply(name, message), status);

/**
 * A fetch handler over a durable engine. POST {basePath}/commands takes a Command as JSON and answers the
 * Reply of engine.handle (the status maps the error: 404 missing, 409 revision or status, 422 snapshot
 * mismatch or a refused signal or snapshot, 400 invalid input, 413 body too large, 500 otherwise).
 * GET {basePath}/events?runId=&pipe= opens a text/event-stream of the events engine.subscribe delivers, with a
 * heartbeat every 15 s, closed when the request aborts. There is no authentication here: put yours in front (see the README of the package). Errors
 * carry a name, a code and a message, never a stack.
 *
 * @example
 * ```ts
 * Bun.serve({ fetch: fetchHandler(engine, { basePath: "/esteira" }) });
 * ```
 */
export function fetchHandler(
	engine: Engine,
	options: FetchHandlerOptions = {},
): (req: Request) => Promise<Response> {
	const base = (options.basePath ?? "").replace(/\/+$/, "");
	const maxBytes = options.maxBodyBytes ?? 1024 * 1024;
	const heartbeatMs = options.heartbeatMs ?? 15_000;
	return async (req) => {
		const { pathname, searchParams } = new URL(req.url);
		if (pathname === `${base}/commands`) {
			if (req.method !== "POST") return failure(405, "TypeError", "use POST");
			return command(engine, req, maxBytes);
		}
		if (pathname === `${base}/events`) {
			if (req.method !== "GET") return failure(405, "TypeError", "use GET");
			return events(engine, req, filterOf(searchParams), heartbeatMs);
		}
		return failure(404, "TypeError", "no such route");
	};
}

async function command(
	engine: Engine,
	req: Request,
	maxBytes: number,
): Promise<Response> {
	const text = await readBody(req, maxBytes);
	if (text === undefined) {
		return failure(413, "TypeError", `body larger than ${maxBytes} bytes`);
	}
	const parsed = parse(text);
	if (!isCommand(parsed)) {
		return failure(400, "TypeError", "body is not a command");
	}
	return json(await engine.handle(parsed));
}

/** The body as text, or undefined when it is over the limit (counted as it streams, not trusting the header). */
async function readBody(
	req: Request,
	maxBytes: number,
): Promise<string | undefined> {
	const declared = Number(req.headers.get("content-length"));
	if (declared > maxBytes) return undefined;
	if (!req.body) return "";
	const reader = req.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel();
			return undefined;
		}
		text += decoder.decode(value, { stream: true });
	}
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function isCommand(value: unknown): value is Command {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string" &&
		COMMANDS.has(value.type)
	);
}

function filterOf(params: URLSearchParams): EventFilter {
	const filter: EventFilter = {};
	const runId = params.get("runId");
	const pipe = params.get("pipe");
	if (runId) filter.runId = runId;
	if (pipe) filter.pipe = pipe;
	return filter;
}

function events(
	engine: Engine,
	req: Request,
	filter: EventFilter,
	heartbeatMs: number,
): Response {
	const encoder = new TextEncoder();
	let stop = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (text: string) => {
				try {
					controller.enqueue(encoder.encode(text));
				} catch {
					stop();
				}
			};
			const unsubscribe = engine.subscribe(filter, (event) =>
				send(frame(event)),
			);
			const timer = setInterval(() => send(HEARTBEAT), heartbeatMs);
			let stopped = false;
			stop = () => {
				if (stopped) return;
				stopped = true;
				clearInterval(timer);
				unsubscribe();
				req.signal.removeEventListener("abort", stop);
				try {
					controller.close();
				} catch {}
			};
			if (req.signal.aborted) return stop();
			req.signal.addEventListener("abort", stop);
			send(HEARTBEAT);
		},
		cancel: () => stop(),
	});
	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		},
	});
}
