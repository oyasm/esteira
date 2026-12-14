/**
 * The shape of a kind definition: everything the static layers need to know about one node kind, so that
 * describe and version ask a table instead of switching on `kind`. Execution and JSON
 * are not part of it. Layer: domain (types only).
 */
import type { CompiledNode, Description, NodeFn, UndoFn } from "../node";

/** The keys a kind adds to its description beyond name, kind, path, mode and children. */
export type DescriptionExtras = Pick<Description, "pipe" | "cases" | "policy">;

/** Marks hashed into the version because they change the shape of the snapshot (codec, exclusion). */
export interface StructureMarks {
	codec?: true;
	snapshot?: false;
	/** Outcomes stored as { ok, value } or { ok: false, error } (a group or a map with settle). */
	settle?: true;
	/** The node's own outcome is stored as { ok, value } or { ok: false, error } ({ run, settle: true }). */
	outcome?: true;
	/** A wait that is a sleep: it completes without a signal once its time has come. */
	sleep?: true;
	/** The dependencies of the branches of a group with needs: they change the order and the state of a run. */
	needs?: Readonly<Record<string, readonly string[]>>;
}

export interface KindDef<N extends CompiledNode> {
	/** Children in description order: stages, branches, cases with otherwise last, or the target. */
	children(node: N): readonly CompiledNode[];
	/** The user functions the node holds itself (never called here). */
	functions(node: N): readonly NodeFn<unknown>[];
	describe(node: N): DescriptionExtras;
	structure(node: N): StructureMarks;
	/**
	 * The nodes a top-level stage of this kind stands for when runFrom or snapshot.at names a stage: the
	 * branches of a parallel group, the node itself for any other kind.
	 */
	entries(node: N): readonly CompiledNode[];
	/** The compensation of the node, if any: its own undo, or the undo of the target it runs at its path. */
	undo(node: N): UndoFn | undefined;
}
