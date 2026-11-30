/**
 * The client side: httpTransport is a Transport over fetch. request posts a command; subscribe reads the SSE
 * stream with fetch (no EventSource, so it runs in Bun and Node), reconnecting with backoff. Layer: http
 */
import type { Transport } from "@esteira/core/durable";
import { sseParser } from "./sse";
import { errorReply } from "./status";
import type { EventFilter, Reply, RunEvent } from "./types";

/** Options of httpTransport. */
export interface HttpTransportOptions {
	/** The fetch to use (default: the global one); the place to add a timeout, a proxy or a test double. */
	fetch?: (input: string, init?: RequestInit) => Promise<Response>;
	/** Headers sent with every request, such as { authorization: "Bearer ..." }. */
	headers?: Record<string, string>;
	/** Wait before reconnecting a stream, in ms: starts at initialMs (default 250), doubles up to maxMs (default 10000). */
	backoff?: { initialMs?: number; maxMs?: number };
}

/**
 * A Transport over HTTP, the client of fetchHandler. request resolves the Reply (a network failure or an
 * unreadable answer is a reply of type "error", never a rejection). subscribe keeps a stream open and
 * reconnects with backoff when it drops; events recorded while it was down are not replayed, read them with
 * a history command (after the count you have).
 *
 * @example
 * ```ts
 * const transport = httpTransport("https://api.example.com/esteira", {
 *   headers: { authorization: `Bearer ${token}` },
 * });
 * ```
 */
export function httpTransport(
	baseUrl: string,
	options: HttpTransportOptions = {},
): Transport {
	const base = baseUrl.replace(/\/+$/, "");
	const doFetch = options.fetch ?? fetch;
	const headers = options.headers ?? {};
	return {
		async request(command) {
			try {
				const response = await doFetch(`${base}/commands`, {
					method: "POST",
					headers: { ...headers, "content-type": "application/json" },
					body: JSON.stringify(command),
				});
				const reply: unknown = await response.json();
				if (isReply(reply)) return reply;
				return errorReply(
					"FetchError",
					`unreadable reply (status ${response.status})`,
				);
			} catch (error) {
				return errorReply(
					"FetchError",
					error instanceof Error ? error.message : String(error),
				);
			}
		},
		subscribe(filter, onEvent) {
			const abort = new AbortController();
			void follow(`${base}/events${query(filter)}`, abort.signal, onEvent, {
				fetch: doFetch,
				headers,
				initialMs: options.backoff?.initialMs ?? 250,
				maxMs: options.backoff?.maxMs ?? 10_000,
			});
			return () => abort.abort();
		},
	};
}

function isReply(value: unknown): value is Reply {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	);
}

interface Follow {
	fetch: (input: string, init?: RequestInit) => Promise<Response>;
	headers: Record<string, string>;
	initialMs: number;
	maxMs: number;
}

function query(filter: EventFilter): string {
	const params = new URLSearchParams();
	if (filter.runId) params.set("runId", filter.runId);
	if (filter.pipe) params.set("pipe", filter.pipe);
	const text = params.toString();
	return text ? `?${text}` : "";
}

async function follow(
	url: string,
	signal: AbortSignal,
	onEvent: (event: RunEvent) => void,
	settings: Follow,
): Promise<void> {
	let wait = settings.initialMs;
	while (!signal.aborted) {
		try {
			const received = await readStream(url, signal, onEvent, settings);
			if (received) wait = settings.initialMs;
		} catch {
			// a dropped connection is retried below
		}
		if (signal.aborted) return;
		await pause(wait, signal);
		wait = Math.min(wait * 2, settings.maxMs);
	}
}

/** Reads one connection to its end; true when it delivered something (so the backoff starts over). */
async function readStream(
	url: string,
	signal: AbortSignal,
	onEvent: (event: RunEvent) => void,
	settings: Follow,
): Promise<boolean> {
	const response = await settings.fetch(url, {
		headers: { ...settings.headers, accept: "text/event-stream" },
		signal,
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		return false;
	}
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	const parse = sseParser();
	let received = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return received;
		for (const payload of parse(value)) {
			received = true;
			onEvent(JSON.parse(payload) as RunEvent);
		}
	}
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
	});
}
