/**
 * A Transport over an engine in the same process: the server side of the protocol (handle, subscribe) used as
 * the client side. For demos and tests; a remote engine is reached with httpTransport from @esteira/http.
 * Layer: dashboard (app)
 */
import type { createEngine, Transport } from "@esteira/core/durable";

/** Drives the engine directly. */
export function localTransport(
	engine: ReturnType<typeof createEngine>,
): Transport {
	return {
		request: (command) => engine.handle(command),
		subscribe: (filter, onEvent) => engine.subscribe(filter, onEvent),
	};
}
