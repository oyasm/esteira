/**
 * RunTree: the live tree of one run, built from the description of its pipe and the events of its run.
 * Layer: dashboard
 */
import type { RunView } from "@esteira/core/observe";
import { duration, errorText, itemProgress, SYMBOLS, show } from "./format";
import type { Transport } from "./types";
import { useRunView } from "./use-run";

type NodeView = RunView["root"];

/** Props of RunTree. */
export interface RunTreeProps {
	/** Where the run comes from. */
	transport: Transport;
	/** The run to follow. */
	runId: string;
}

function Captured({ node }: { node: NodeView }) {
	const hasInput = "input" in node;
	const hasOutput = "output" in node;
	if (!hasInput && !hasOutput) return null;
	return (
		<details>
			<summary className="ed-muted">values</summary>
			{hasInput && <pre>{`input: ${show(node.input)}`}</pre>}
			{hasOutput && <pre>{`output: ${show(node.output)}`}</pre>}
		</details>
	);
}

function NodeLine({ node, current }: { node: NodeView; current: boolean }) {
	const progress = itemProgress(node);
	return (
		<div className="ed-line" aria-current={current ? "step" : undefined}>
			<span className="ed-sym" title={node.status}>
				{SYMBOLS[node.status]}
			</span>
			<span>{node.name}</span>
			{node.kind !== "step" && <span className="ed-tag">{node.kind}</span>}
			{node.attempts > 1 && (
				<span className="ed-tag">{`attempt ${node.attempts}`}</span>
			)}
			{node.choice !== undefined && (
				<span className="ed-tag">{`→ ${node.choice}`}</span>
			)}
			{progress && <span className="ed-tag">{progress}</span>}
			{node.duration !== undefined && (
				<span className="ed-muted">{duration(node.duration)}</span>
			)}
		</div>
	);
}

function Node({
	node,
	current,
}: {
	node: NodeView;
	current: readonly string[];
}) {
	return (
		<li data-status={node.status} data-path={node.path}>
			<NodeLine node={node} current={current.includes(node.path)} />
			{node.error !== undefined && (
				<div className="ed-error">{errorText(node.error)}</div>
			)}
			<Captured node={node} />
			{node.children.length > 0 && (
				<ul>
					{node.children.map((child) => (
						<Node key={child.path} node={child} current={current} />
					))}
				</ul>
			)}
		</li>
	);
}

/**
 * The tree of a run with the same symbols as renderTree, per node: its status, kind, attempts, the case a
 * strategy chose, "done/total" for a map, its duration and the values the engine captured (already redacted by
 * the server). It follows the run live. Without an EventStore in the engine there is no history: the tree of a
 * stopped run then comes from the trail of its last snapshot, with a notice saying so.
 * @example
 * <RunTree transport={transport} runId="r1" />
 */
export function RunTree({ transport, runId }: RunTreeProps) {
	const { view, error, fromSnapshot } = useRunView(transport, runId);
	return (
		<section className="esteira-dash" aria-label={`Run ${runId}`}>
			{error && (
				<p className="ed-error" role="alert">
					{error}
				</p>
			)}
			{!view && !error && <p className="ed-muted">Loading...</p>}
			{view && (
				<>
					<h3>{`${view.pipe} ${view.status}`}</h3>
					{fromSnapshot && (
						<p className="ed-muted" data-notice="no-history">
							No event history (the engine has no EventStore): the tree shows
							the last snapshot.
						</p>
					)}
					<ul className="ed-tree">
						<Node node={view.root} current={view.current} />
					</ul>
				</>
			)}
		</section>
	);
}
