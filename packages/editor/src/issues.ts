/**
 * Live validation placed on blocks: each issue of validateSpecWith goes to the deepest block its pointer
 * is in (an issue on a stage goes to its first block); what fits no block stays on the root. Layer: editor
 */
import type { SpecIssue } from "@esteira/core/spec";

/** The issues of each block pointer; "" holds the ones of the pipe itself. */
export type IssueMap = ReadonlyMap<string, readonly SpecIssue[]>;

const within = (pointer: string, block: string) =>
	pointer === block || pointer.startsWith(`${block}/`);

function ownerOf(pointer: string, blocks: readonly string[]): string {
	let owner = "";
	for (const block of blocks)
		if (within(pointer, block) && block.length > owner.length) owner = block;
	if (owner !== "") return owner;
	return blocks.find((block) => within(block, pointer)) ?? "";
}

/** The issues grouped by the block that shows them. */
export function placeIssues(
	issues: readonly SpecIssue[],
	blocks: readonly string[],
): IssueMap {
	const placed = new Map<string, SpecIssue[]>();
	for (const issue of issues) {
		const owner = ownerOf(issue.pointer, blocks);
		placed.set(owner, [...(placed.get(owner) ?? []), issue]);
	}
	return placed;
}
