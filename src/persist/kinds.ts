/**
 * How each node kind takes part in a snapshot and in the restore plan of resume: whether its output is
 * stored under its own path, and which choice resume keeps for it when it was in progress. Exhaustive over
 * NodeKind, so a new kind fails to compile until it is described here. Layer: persist.
 */
import type {
	CompiledNode,
	NodeKind,
	NodeMap,
	StrategyNode,
} from "../domain/node";

export interface PersistKind<N extends CompiledNode> {
	/** False when the node has no output of its own in snapshot.state (a parallel group: its branches have). */
	readonly stored: boolean;
	/**
	 * For a node that is not done, given the done paths: the choice resume keeps so the run goes on where it
	 * stopped (the case of a strategy, "then" for a when), or undefined when there is none. at is the path of
	 * the node in the run, which differs from node.path inside a map item ("items/~3/pay" for "items/~/pay").
	 */
	choice(node: N, done: ReadonlySet<string>, at: string): string | undefined;
	/**
	 * True when the value stored at the node's path says it started without being done: the item count a
	 * map stores while its items run (its output, the list of results, replaces it when it ends).
	 */
	partial?(value: unknown): boolean;
}

const isBelow = (path: string, at: string): boolean =>
	path.startsWith(`${at}/`) || path.startsWith(`${at}:`);

/** True when something done is strictly below the path. */
const hasDoneBelow = (done: ReadonlySet<string>, at: string): boolean => {
	for (const path of done) if (isBelow(path, at)) return true;
	return false;
};

/** True when the path itself is done or something done is below it. */
const hasDoneAtOrBelow = (done: ReadonlySet<string>, at: string): boolean =>
	done.has(at) || hasDoneBelow(done, at);

/** The case of a strategy that has something done, if any. */
function chosenCase(
	node: StrategyNode,
	done: ReadonlySet<string>,
	at: string,
): string | undefined {
	const cases = Object.keys(node.cases);
	if (node.otherwise) cases.push(node.otherwise.name);
	return cases.find((name) => hasDoneAtOrBelow(done, `${at}:${name}`));
}

const noChoice = (): undefined => undefined;

export const PERSIST_KINDS: {
	readonly [K in NodeKind]: PersistKind<NodeMap[K]>;
} = {
	step: { stored: true, choice: noChoice },
	pipe: { stored: true, choice: noChoice },
	parallel: { stored: false, choice: noChoice },
	strategy: { stored: true, choice: chosenCase },
	when: {
		stored: true,
		choice: (_node, done, at) => (hasDoneBelow(done, at) ? "then" : undefined),
	},
	map: {
		stored: true,
		choice: noChoice,
		partial: (value) => typeof value === "number",
	},
	wait: { stored: true, choice: noChoice },
};

/** The persist definition of a node's kind, typed for that node (`persistOf(node).choice(node, done)`). */
export function persistOf<K extends NodeKind>(
	node: NodeMap[K] & { readonly kind: K },
): PersistKind<NodeMap[K]> {
	return PERSIST_KINDS[node.kind];
}
