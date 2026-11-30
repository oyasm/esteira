/**
 * The nodes a snapshot holds as completed that have an undo, in the order they completed, as compensation calls
 * them: what pipe.cancel(snapshot) undoes, and what resume hands to the run so that a resumed run that fails
 * compensates them too. A node is completed when its last trail entry is ok or restored; a strategy that
 * completed also stands for the case it chose (trail entry choice), whose output is the strategy's. A node
 * whose last trail entry is "undone" was compensated already (the run that failed, a retry of its parent) and
 * is left out, so a snapshot is never compensated twice. The output
 * is decoded when the undo runs (what decode throws fails that undo). The level an undo sees is rebuilt from
 * the snapshot: the outputs of its level by step name, with input only at the top level.
 *
 * Layer: persist
 */
import { kindOf } from "../domain/kinds";
import {
	type CompiledNode,
	type CompiledPipe,
	type PipeNode,
	type StrategyNode,
	undoOf,
} from "../domain/node";
import {
	isItemPath,
	itemIndexOf,
	lastSegment,
	levelPrefix,
	normalizePath,
	parentPath,
} from "../domain/path";
import type { SnapshotData } from "../domain/snapshot";
import type { Done, UndoLevel } from "../exec/compensate";
import type { TrailEntry } from "../types";
import { decodeValue } from "./restore-plan";
import { settledPaths } from "./snapshot";

const COMPLETED = new Set(["ok", "restored"]);

/** The last trail entry of each path, in the order of those entries. */
function lastEntries(trail: readonly TrailEntry[]): TrailEntry[] {
	const last = new Map<string, number>();
	trail.forEach((entry, index) => {
		last.set(entry.path, index);
	});
	return [...last.values()]
		.sort((a, b) => a - b)
		.flatMap((index) => trail[index] ?? []);
}

/** The case a strategy ran for the key it chose: its own case, else otherwise. */
function caseOf(node: StrategyNode, choice: string): CompiledNode | undefined {
	return Object.hasOwn(node.cases, choice)
		? node.cases[choice]
		: node.otherwise;
}

/** Reads one snapshot: its decoded values and the levels its undos see, built once per level. */
class SnapshotReader {
	private readonly levels = new Map<string, UndoLevel>();

	constructor(
		readonly pipe: CompiledPipe,
		readonly data: SnapshotData,
		readonly parent: unknown,
	) {}

	nodeAt(path: string): CompiledNode | undefined {
		return this.pipe.byPath.get(normalizePath(path));
	}

	/** The decoded value at path (a settled outcome gives its value), or undefined when the snapshot has none. */
	value(path: string, node: CompiledNode): unknown {
		const state = this.data.state;
		if (!Object.hasOwn(state, path)) return undefined;
		const value = decodeValue(this.pipe, node, path, state[path]);
		if (!settledPaths(this.pipe).has(normalizePath(path))) return value;
		return (value as { value?: unknown }).value;
	}

	/** A completed node with an undo, at the path it completed at, with the output stored at from. */
	done(path: string, node: CompiledNode, from: string): Done | undefined {
		const undo = undoOf(node);
		const source = this.nodeAt(from);
		if (undo === undefined || source === undefined) return undefined;
		return {
			path,
			node,
			undo,
			level: this.levelOf(levelPrefix(path)),
			output: () => this.value(from, source),
		};
	}

	/** The level whose stages live at prefix + "/" (prefix "" is the top level). */
	levelOf(prefix: string): UndoLevel {
		let level = this.levels.get(prefix);
		if (level === undefined) {
			level = this.buildLevel(prefix);
			this.levels.set(prefix, level);
		}
		return level;
	}

	private buildLevel(prefix: string): UndoLevel {
		const state: Record<string, unknown> = {
			input: prefix === "" ? this.data.input : undefined,
		};
		for (const path of Object.keys(this.data.state)) {
			const node = this.nodeAt(path);
			if (node === undefined || stagePrefix(path) !== prefix) continue;
			state[lastSegment(path)] = this.safeValue(path, node);
		}
		const index = itemIndexOf(prefix);
		const level: UndoLevel = {
			state,
			parent:
				prefix === "" ? this.parent : this.levelOf(outerLevel(prefix)).state,
			pipe: this.pipeNameAt(prefix),
		};
		return index === undefined ? level : { ...level, index };
	}

	/** A sibling value for the state of a level: decoded, or as stored when decode throws. */
	private safeValue(path: string, node: CompiledNode): unknown {
		try {
			return this.value(path, node);
		} catch {
			return this.data.state[path];
		}
	}

	/** The name of the pipe whose stages live at prefix: the root, or the nested pipe mounted there. */
	private pipeNameAt(prefix: string): string {
		if (prefix === "") return this.pipe.name;
		const node = this.nodeAt(prefix);
		const mounted = node && mountedPipe(node);
		if (mounted) return mounted.pipe ?? mounted.name;
		return this.pipeNameAt(outerLevel(prefix));
	}
}

/** The pipe mounted at a node: the node itself, or the pipe its target (at the same path) mounts. */
function mountedPipe(node: CompiledNode): PipeNode | undefined {
	if (node.kind === "pipe") return node;
	for (const child of kindOf(node).children(node))
		if (child.path === node.path) return mountedPipe(child);
	return undefined;
}

/**
 * The level around the level at prefix: the one its mount node runs in, or for an item the one around its map
 * (the parent a mounted pipe and an item get).
 */
function outerLevel(prefix: string): string {
	return levelPrefix(isItemPath(prefix) ? (parentPath(prefix) ?? "") : prefix);
}

/** The prefix of the level a stored stage belongs to, or undefined for a case or an item (not a stage). */
function stagePrefix(path: string): string | undefined {
	const slash = path.lastIndexOf("/");
	if (path.lastIndexOf(":") > slash || isItemPath(path)) return undefined;
	return slash < 0 ? "" : path.slice(0, slash);
}

/**
 * The completed nodes of the snapshot that have an undo, in the order they completed: what compensation
 * undoes, last first. parent: ctx.parent of the top level.
 */
export function doneOf(
	pipe: CompiledPipe,
	data: SnapshotData,
	parent: unknown,
): Done[] {
	const reader = new SnapshotReader(pipe, data, parent);
	const last = lastEntries(data.trail);
	const undone = new Set(
		last.flatMap((entry) => (entry.status === "undone" ? [entry.path] : [])),
	);
	const out: Done[] = [];
	for (const entry of last) {
		if (!COMPLETED.has(entry.status)) continue;
		const node = reader.nodeAt(entry.path);
		if (node === undefined) continue;
		const chosen = chosenCase(reader, node, entry, undone);
		if (chosen) out.push(chosen);
		const found = reader.done(entry.path, node, entry.path);
		if (found) out.push(found);
	}
	return out;
}

/** The case a completed strategy chose, as a completed node, unless it was undone already. */
function chosenCase(
	reader: SnapshotReader,
	node: CompiledNode,
	entry: TrailEntry,
	undone: ReadonlySet<string>,
): Done | undefined {
	if (node.kind !== "strategy" || entry.choice === undefined) return undefined;
	const chosen = caseOf(node, entry.choice);
	if (chosen === undefined) return undefined;
	const path = `${entry.path}:${chosen.name}`;
	return undone.has(path) ? undefined : reader.done(path, chosen, entry.path);
}
