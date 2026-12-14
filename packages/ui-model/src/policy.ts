/**
 * Which policy keys a kind of block takes, read from specSchema (the JSON Schema of a spec) so the rule has
 * one home: the schema that validateSpec and the editors share. Layer: ui-model
 */
import { specSchema } from "@esteira/core/spec";
import { isRecord } from "./pointer";
import type { BlockKind, PolicyKey } from "./types";

const POLICY_KEYS: readonly PolicyKey[] = [
	"retry",
	"timeout",
	"capture",
	"codec",
	"snapshot",
	"undo",
	"concurrency",
	"settle",
];

function definitions(): Record<string, unknown> {
	return isRecord(specSchema.$defs) ? specSchema.$defs : {};
}

/** The schema of the node variant (or of the parallel stage) a kind of block follows. */
function variantOf(kind: BlockKind): unknown {
	const defs = definitions();
	if (kind === "parallel") return defs.parallelStage;
	const node = defs.node;
	const variants =
		isRecord(node) && Array.isArray(node.oneOf) ? node.oneOf : [];
	return variants.find(
		(variant) =>
			isRecord(variant) &&
			Array.isArray(variant.required) &&
			variant.required[0] === kind,
	);
}

/**
 * The policy keys a block of this kind takes: retry and timeout on a use, a pipe, a when or a map; settle on
 * a use, a pipe or a when (its outcome enters the state); capture, codec, snapshot and undo on a value;
 * concurrency and settle on a map or a parallel stage (outcomes of its items or branches); none on a
 * strategy, a wait, a stage or an opaque node.
 * @example
 * policyKeysOf("value"); // ["capture", "codec", "snapshot", "undo"]
 */
export function policyKeysOf(kind: BlockKind): readonly PolicyKey[] {
	const variant = variantOf(kind);
	const properties = isRecord(variant) ? variant.properties : undefined;
	if (!isRecord(properties)) return [];
	return POLICY_KEYS.filter((key) => Object.hasOwn(properties, key));
}
