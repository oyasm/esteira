/**
 * New blocks: the node each kind starts as, and step names that are still free in a pipe (asked of the
 * model, so the naming rules are not repeated here). Layer: editor
 */
import type { PipeSpec } from "@esteira/core/spec";
import {
	freeStepName,
	type NodeSpec,
	type RegistryManifest,
	type StageSpec,
} from "@esteira/ui-model";

/** The kinds of node the editor can add. */
export type NewKind =
	| "use"
	| "value"
	| "when"
	| "strategy"
	| "map"
	| "wait"
	| "sleep"
	| "pipe";

/** The kinds of node, in the order the menus list them. */
export const NODE_KINDS: readonly NewKind[] = [
	"use",
	"value",
	"when",
	"strategy",
	"map",
	"wait",
	"sleep",
	"pipe",
];

const leaf: NodeSpec = { value: null };

/** The node a new block of kind starts as: the first function or pipe of the manifest when there is one. */
export function newNode(kind: NewKind, manifest: RegistryManifest): NodeSpec {
	switch (kind) {
		case "use":
			return { use: Object.keys(manifest.functions)[0] ?? "" };
		case "value":
			return leaf;
		case "when":
			return { when: "$input", run: leaf };
		case "strategy":
			return { strategy: "$input", cases: { a: leaf } };
		case "map":
			return { map: "$input", run: leaf };
		case "wait":
			return { wait: {} };
		case "sleep":
			return { sleep: { for: 60_000 } };
		case "pipe":
			return {
				pipe: Object.keys(manifest.pipes ?? {})[0] ?? {
					name: "inline",
					stages: [{ step: leaf }],
				},
			};
	}
}

/** A new stage: one step of kind, or a parallel group of two value branches. */
export function newStage(
	pipe: PipeSpec,
	kind: NewKind | "parallel",
	manifest: RegistryManifest,
): StageSpec {
	if (kind !== "parallel")
		return { [freeStepName(pipe, kind)]: newNode(kind, manifest) };
	const first = freeStepName(pipe, "branch");
	const second = freeStepName(pipe, "branch", [first]);
	return { parallel: { [first]: leaf, [second]: leaf } };
}
