/**
 * An in-memory engine over the example pipes of the app, reached through the local transport: the real server
 * side under the components, for tests. Layer: dashboard (tests only)
 */
import { createEngine } from "esteira/durable";
import { memoryEvents, memoryStore } from "esteira/testing";
import { localTransport } from "../app/local-transport";
import { booking, refund, thumbnails } from "../app/pipes";

/** A fresh engine (store and events in memory) and the Transport over it. */
export function fixture() {
	const engine = createEngine({
		pipes: { refund, thumbnails, booking },
		store: memoryStore(),
		events: memoryEvents(),
	});
	return { engine, transport: localTransport(engine) };
}
