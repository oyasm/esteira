import type { CompiledNode, Description } from "./compile";

/**
 * @internal The static description of a compiled node. Pure: never calls user functions. Optional keys are
 * left out when absent (never undefined), so JSON.stringify is stable; the snapshot version hashes it.
 */
export function describeNode(node: CompiledNode): Description {
	const out: Description = {
		name: node.name,
		kind: node.kind,
		path: node.path,
		mode: node.mode,
	} as Description;
	if (node.kind === "pipe" && node.path !== "" && node.pipe !== undefined)
		out.pipe = node.pipe;
	out.children = [];
	if (node.stages) out.children = node.stages.map(describeNode);
	else if (node.target) out.children = [describeNode(node.target)];
	else if (node.kind === "strategy") {
		const cases = Object.values(node.cases ?? {});
		if (node.otherwise) cases.push(node.otherwise);
		out.children = cases.map(describeNode);
		out.cases = cases.map((c) => c.name);
	}
	const policy: NonNullable<Description["policy"]> = {};
	if (node.options?.retry) policy.retry = node.options.retry.times;
	if (node.options?.timeout !== undefined)
		policy.timeout = node.options.timeout;
	if (node.concurrency !== undefined) policy.concurrency = node.concurrency;
	if (Object.keys(policy).length > 0) out.policy = policy;
	return out;
}
