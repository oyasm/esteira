import type { Observer, PipeEvent } from "../types";

/** An observer that keeps every event it receives, as plain data. */
export interface EventRecorder extends Observer {
	(event: PipeEvent): void;
	readonly events: readonly PipeEvent[];
	/** The events of one type, with the type narrowed. */
	of<T extends PipeEvent["type"]>(type: T): Extract<PipeEvent, { type: T }>[];
	/** Empties the recording; `events` stays the same array. */
	clear(): void;
}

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
