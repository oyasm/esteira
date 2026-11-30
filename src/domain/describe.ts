/**
 * The static description of a compiled node, built from the kind table. Pure: never calls user functions.
 * Layer: domain.
 */
import { kindOf } from "./kinds";
import type { CompiledNode, Description } from "./node";

/**
 * @internal The static description of a compiled node. Optional keys are left out when absent (never
 * undefined), so JSON.stringify is stable; the snapshot version hashes it.
 */
export function describeNode(node: CompiledNode): Description {
	const kind = kindOf(node);
	const extras = kind.describe(node);
	const out: Description = {
		name: node.name,
		kind: node.kind,
		path: node.path,
		mode: node.mode,
		...(extras.pipe !== undefined ? { pipe: extras.pipe } : {}),
		children: kind.children(node).map(describeNode),
	};
	if (extras.cases) out.cases = extras.cases;
	if (extras.policy) out.policy = extras.policy;
	return out;
}
