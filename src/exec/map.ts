/**
 * The work of a map: its selector gives the list, and the target runs once per item, as a group (see
 * parallel.ts) with the concurrency of the map (1 by default). Each item runs at "path/~i" in a level of its
 * own: state { input: item }, parent the state around the map, ctx.index i. The length of the list is kept
 * in the outputs (and so in snapshots) as soon as it is known; on resume a list of another length is
 * EsteiraError "snapshot-mismatch" with reason "items". Layer: exec.
 */
import { EsteiraError } from "../domain/errors";
import type { MapNode } from "../domain/node";
import { invoke } from "./call";
import { updateOutputs } from "./checkpoint";
import type { Driver } from "./driver";
import { emitItems } from "./emit";
import { fail } from "./failure";
import type { Runners } from "./kinds";
import type { Scope } from "./scope";
import { type Frame, type Level, markFatal } from "./state";
import { chain, type Maybe } from "./util";

/** The level an item runs in. */
function itemLevel(level: Level, item: unknown, index: number): Level {
	return {
		state: { input: item },
		parent: level.state,
		pipe: level.pipe,
		index,
		item: true,
	};
}

/** Throws when resume knows the length of this list and the list now has another one. */
function checkCount(
	f: Frame,
	scope: Scope,
	node: MapNode,
	count: number,
	attempt: number,
): void {
	const expected = scope.noRestore ? undefined : f.counts?.get(node.path);
	if (expected === undefined || expected === count) return;
	const error = new EsteiraError(
		"snapshot-mismatch",
		{
			reason: "items",
			path: node.path,
			expected: String(expected),
			actual: String(count),
		},
		`esteira: the map "${node.path}" has ${count} items, the snapshot has ${expected}`,
	);
	markFatal(f, error);
	throw fail(f, error, node, attempt, "snapshot", scope);
}

/** The list of a map, checked: an array, of the length the snapshot saw (on resume). */
function listOf(
	f: Frame,
	scope: Scope,
	node: MapNode,
	value: unknown,
	attempt: number,
): readonly unknown[] {
	if (!Array.isArray(value))
		throw fail(
			f,
			new TypeError(`esteira: the map of "${node.path}" must give an array`),
			node,
			attempt,
			"select",
			scope,
		);
	checkCount(f, scope, node, value.length, attempt);
	updateOutputs(f, (outputs) => outputs.set(node.path, value.length));
	emitItems(f, scope, node, value.length);
	return value;
}

/** One attempt of a map: the list, then every item through the stage runner (settled with settle). */
export function runMap(
	r: Runners,
	d: Driver,
	f: Frame,
	node: MapNode,
	level: Level,
	scope: Scope,
	attempt: number,
): Maybe<unknown> {
	return chain(
		invoke(d, f, node.select, node, level, scope, attempt, "select"),
		(value) => {
			const list = listOf(f, scope, node, value, attempt);
			const runner = node.settle ? r.settled : r.stage;
			return d.group(
				f,
				{
					owner: node,
					members: list.map((_, index) => node.item(index)),
					limit: node.concurrency ?? 1,
				},
				scope,
				(member, index, inner) =>
					runner(d, f, member, itemLevel(level, list[index], index), inner),
			);
		},
	);
}
