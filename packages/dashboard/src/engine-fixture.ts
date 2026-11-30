/**
 * An in-memory engine over the example pipes of the app, reached through the local transport: the real server
 * side under the components, for tests. Layer: dashboard (tests only)
 */
import {
	createEngine,
	type EventStore,
	type Transport,
} from "@esteira/core/durable";
import { memoryEvents, memoryStore } from "@esteira/core/testing";
import { localTransport } from "../app/local-transport";
import { booking, refund, thumbnails } from "../app/pipes";

function engineWith(events: EventStore | undefined) {
	const engine = createEngine({
		pipes: { refund, thumbnails, booking },
		store: memoryStore(),
		...(events && { events }),
	});
	return { engine, transport: localTransport(engine) };
}

/** A fresh engine (store and events in memory) and the Transport over it. */
export function fixture() {
	return engineWith(memoryEvents());
}

/** A fresh engine with no EventStore (its history is always empty) and the Transport over it. */
export function fixtureWithoutEvents() {
	return engineWith(undefined);
}

/** The transport, counting the calls of subscribe and the streams still open. */
export function countingTransport(transport: Transport) {
	const counts = { subscribes: 0, open: 0 };
	const counted: Transport = {
		request: (command) => transport.request(command),
		subscribe(filter, onEvent) {
			counts.subscribes++;
			counts.open++;
			const stop = transport.subscribe(filter, onEvent);
			return () => {
				counts.open--;
				stop();
			};
		},
	};
	return { transport: counted, counts };
}
