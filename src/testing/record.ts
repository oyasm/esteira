/**
 * recordEvents(): an observer that keeps every event it receives, for asserting on them in tests.
 * Layer: testing.
 */

import type { Observer, PipeEvent } from "../types";

/** An observer that keeps every event it receives, as plain data. */
export interface EventRecorder extends Observer {
	(event: PipeEvent): void;
	/** Every event received, in order. */
	readonly events: readonly PipeEvent[];
	/** The events of one type, with the type narrowed. */
	of<T extends PipeEvent["type"]>(type: T): Extract<PipeEvent, { type: T }>[];
	/** Empties the recording; `events` stays the same array. */
	clear(): void;
}

/** An observer that records the events of the runs it is given to (in `observers`). */
export function recordEvents(): EventRecorder {
	const events: PipeEvent[] = [];
	const record = (event: PipeEvent): void => {
		events.push(event);
	};
	return Object.assign(record, {
		events,
		of<T extends PipeEvent["type"]>(type: T) {
			return events.filter(
				(event): event is Extract<PipeEvent, { type: T }> =>
					event.type === type,
			);
		},
		clear() {
			events.length = 0;
		},
	});
}
