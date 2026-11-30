/**
 * The live tree of a run for a UI: the description of the pipe with the state the events have given it.
 * Layer: ui-model
 */
import type { PipeEvent } from "@esteira/core";
import {
	applyEvent,
	createRunView,
	type Description,
	type RunView,
} from "@esteira/core/observe";

/**
 * The run tree after the events, folded by the same reducer as monitor(). Give it the events seen so far
 * (or fold the next one yourself with applyEvent): the view of the first run it sees is the one it follows.
 * @example
 * const view = liveTree(checkout.describe(), events);
 * view.current; // the deepest running paths
 */
export function liveTree(
	description: Description,
	events: readonly PipeEvent[],
): RunView {
	return events.reduce(applyEvent, createRunView(description));
}
