/**
 * The text inside Mermaid labels: escaping, policies and the status line of a run. Layer: observe.
 */
import type { NodeStatus } from "../domain/context";
import type { Description } from "../domain/node";
import { duration, itemProgress, NO_DURATION } from "./format";
import type { MonitorNode } from "./monitor-types";

export function escapeLabel(text: string): string {
	return text
		.replace(/"/g, "#quot;")
		.replace(/</g, "#lt;")
		.replace(/>/g, "#gt;");
}

/** The title with its retry and timeout on a second line. */
export function titleWithPolicy(
	title: string,
	policy: Description["policy"],
): string {
	const out = escapeLabel(title);
	if (!policy) return out;
	const parts: string[] = [];
	if (policy.retry !== undefined) parts.push(`retry=${policy.retry}`);
	if (policy.timeout !== undefined) parts.push(`timeout=${policy.timeout}ms`);
	return parts.length > 0 ? `${out}<br/>${parts.join(" ")}` : out;
}

/** The status line: status, duration when finished, attempts after a retry, the chosen case, map progress. */
export function statusLine(
	status: NodeStatus,
	ms: number | undefined,
	found?: MonitorNode,
): string {
	const parts: string[] = [status];
	if (ms !== undefined && !NO_DURATION.includes(status)) {
		parts.push(duration(ms));
	}
	if (found && found.attempts > 1) parts.push(`attempts=${found.attempts}`);
	if (found?.choice !== undefined) parts.push(`→ ${escapeLabel(found.choice)}`);
	const items = found ? itemProgress(found) : undefined;
	if (items !== undefined) parts.push(items);
	return `<br/>${parts.join(" ")}`;
}
