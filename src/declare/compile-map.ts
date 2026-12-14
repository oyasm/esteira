/**
 * Compilation of { map, run, concurrency?, settle?, retry?, timeout?, capture? }: the selector of the list,
 * the target compiled at the template path "path/~", and a compiler of the target at the path of each item
 * ("path/~3"), so the events, snapshots and replacements of an item carry its own path. The compiler of a
 * node value is passed in, as in compile-branches.ts. Layer: declare.
 */
import type { CompiledNode, MapNode } from "../domain/node";
import { ITEM, itemPath } from "../domain/path";
import type { Compile } from "./compile-branches";
import {
	type At,
	compileOptions,
	declarationError,
	finish,
	needFunction,
	noAsyncInSync,
} from "./compile-options";

/** concurrency of a map: an integer >= 1, refused in a sync pipe (items run one after the other). */
function concurrencyOf(value: unknown, at: At): { concurrency?: number } {
	if (value === undefined) return {};
	if (at.mode === "sync")
		throw declarationError(
			"sync-concurrency",
			"a sync pipe runs items in order: concurrency is not accepted",
			at,
		);
	if (!(typeof value === "number" && Number.isInteger(value) && value >= 1))
		throw declarationError(
			"invalid-option",
			"concurrency must be an integer >= 1",
			at,
		);
	return { concurrency: value };
}

function settleOf(value: unknown, at: At): { settle?: true } {
	if (value === undefined) return {};
	if (value !== true)
		throw declarationError("invalid-option", "settle accepts only true", at);
	return { settle: value };
}

/** The compiler of the target at each item path, compiled on first use and kept. */
function itemCompiler(
	run: unknown,
	at: At,
	compile: Compile,
): (index: number) => CompiledNode {
	const items: CompiledNode[] = [];
	return (index) => {
		let found = items[index];
		if (found === undefined) {
			found = compile(run, {
				...at,
				name: `${ITEM}${index}`,
				path: itemPath(at.path, index),
			});
			items[index] = found;
		}
		return found;
	};
}

export function compileMap(
	value: Record<string, unknown>,
	at: At,
	compile: Compile,
): MapNode {
	const select = value.map;
	needFunction(select, at, "map");
	noAsyncInSync(select, at, "map");
	if (value.run === undefined)
		throw declarationError("invalid-node", "map needs run", at);
	const options = compileOptions(value, at);
	if (options?.retry?.until)
		throw declarationError(
			"invalid-option",
			"a map takes no retry.until: put it on the run of each item",
			at,
		);
	const target = compile(value.run, {
		...at,
		name: ITEM,
		path: `${at.path}/${ITEM}`,
	});
	return finish(
		{
			kind: "map",
			name: at.name,
			path: at.path,
			mode: at.mode,
			select,
			target,
			item: itemCompiler(value.run, at, compile),
			...concurrencyOf(value.concurrency, at),
			...settleOf(value.settle, at),
			...(options ? { options } : {}),
		},
		value,
	);
}
