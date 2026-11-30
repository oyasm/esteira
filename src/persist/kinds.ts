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
	 * stopped (the case of a strategy, "then" for a when), or undefined when there is none.
	 */
	choice(node: N, done: ReadonlySet<string>): string | undefined;
}

const isBelow = (path: string, node: CompiledNode): boolean =>
	path.startsWith(`${node.path}/`) || path.startsWith(`${node.path}:`);

/** True when something done is strictly below the node. */
const hasDoneBelow = (
	done: ReadonlySet<string>,
	node: CompiledNode,
): boolean => {
	for (const path of done) if (isBelow(path, node)) return true;
	return false;
};

/** True when the node itself is done or something done is below it. */
const hasDoneAtOrBelow = (
	done: ReadonlySet<string>,
	node: CompiledNode,
): boolean => done.has(node.path) || hasDoneBelow(done, node);

/** The case of a strategy that has something done, if any. */
function chosenCase(
	node: StrategyNode,
	done: ReadonlySet<string>,
): string | undefined {
	const cases = Object.entries(node.cases);
	if (node.otherwise) cases.push([node.otherwise.name, node.otherwise]);
	return cases.find(([, c]) => hasDoneAtOrBelow(done, c))?.[0];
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
		choice: (node, done) => (hasDoneBelow(done, node) ? "then" : undefined),
	},
};

/** The persist definition of a node's kind, typed for that node (`persistOf(node).choice(node, done)`). */
export function persistOf<K extends NodeKind>(
	node: NodeMap[K] & { readonly kind: K },
): PersistKind<NodeMap[K]> {
	return PERSIST_KINDS[node.kind];
}
