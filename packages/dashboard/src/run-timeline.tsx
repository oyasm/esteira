/**
 * RunTimeline: the recorded events of one run as a time-ordered list. Layer: dashboard
 */
import { duration, errorText } from "./format";
import type { RunEvent, Transport } from "./types";
import { useRunView } from "./use-run";

/** Props of RunTimeline. */
export interface RunTimelineProps {
	/** Where the run comes from. */
	transport: Transport;
	/** The run to follow. */
	runId: string;
}

/** What an event says besides its type and path. */
function detail(event: RunEvent): string {
	switch (event.type) {
		case "run:start":
			return event.resumed ? `${event.pipe} (resumed)` : event.pipe;
		case "run:end":
			return `${event.status} in ${duration(event.duration)}${event.error ? ` ${errorText(event.error)}` : ""}`;
		case "node:start":
			return `attempt ${event.attempt}`;
		case "node:retry":
			return `attempt ${event.attempt} failed, next in ${duration(event.delay)}: ${errorText(event.error)}`;
		case "node:items":
			return `${event.count} items`;
		case "node:choice":
			return `chose ${event.choice}`;
		case "node:undo":
			return `${event.status} in ${duration(event.duration)}`;
		case "node:end":
			return `${event.status} in ${duration(event.duration)}${event.error ? ` ${errorText(event.error)}` : ""}`;
		default:
			return "";
	}
}

/**
 * One line per recorded event, with the time since the first one, the event type, the node path and what it
 * says (attempt, retry delay, chosen case, item count, status and duration). It follows the run live.
 * @example
 * <RunTimeline transport={transport} runId="r1" />
 */
export function RunTimeline({ transport, runId }: RunTimelineProps) {
	const { events, error } = useRunView(transport, runId);
	const origin = events[0]?.at ?? 0;
	return (
		<section className="esteira-dash" aria-label={`Timeline of ${runId}`}>
			{error && (
				<p className="ed-error" role="alert">
					{error}
				</p>
			)}
			<ol className="ed-timeline">
				{events.map((event, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the history is append-only, an event's place is its identity
					<li key={i}>
						<span className="ed-at">{`+${duration(event.at - origin)}`}</span>
						<span>{event.type}</span>
						<span>{"path" in event ? event.path : ""}</span>
						<span className="ed-muted">{detail(event)}</span>
					</li>
				))}
			</ol>
		</section>
	);
}
