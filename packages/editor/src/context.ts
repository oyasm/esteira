/**
 * What every block of the editor reads: the spec, the manifest, the issues placed on blocks, the kind of
 * each block, the selected block, and the two ways to change the spec. Layer: editor
 */
import type { PipeSpec, SpecIssue } from "@esteira/core/spec";
import type {
	BlockKind,
	EditResult,
	RegistryManifest,
} from "@esteira/ui-model";
import { setAt } from "@esteira/ui-model";
import { createContext, useContext } from "react";
import type { IssueMap } from "./issues";

/** The state and actions the blocks share. */
export interface Editor {
	readonly spec: PipeSpec;
	readonly manifest: RegistryManifest;
	/** Every issue of the spec, in the order validateSpecWith gives them. */
	readonly allIssues: readonly SpecIssue[];
	/** The issues placed on blocks, by block pointer. */
	readonly issues: IssueMap;
	/** The issues of the last edit the model refused. */
	readonly refused: readonly SpecIssue[];
	/** The kind of each block, by pointer (blocksOf of the model). */
	readonly kinds: ReadonlyMap<string, BlockKind>;
	readonly selected: string | undefined;
	select(pointer: string): void;
	/** Hands a new spec to onChange. */
	commit(next: PipeSpec): void;
	/** Commits the spec of an operation of the model, or shows the issues that refused it. */
	apply(result: EditResult): void;
	/** Shows issues that stopped an edit (not issues of the spec). */
	refuse(issues: readonly SpecIssue[]): void;
}

export const EditorContext = createContext<Editor | undefined>(undefined);

/** The editor around a block; a block outside SpecEditor is a programming error. */
export function useEditor(): Editor {
	const editor = useContext(EditorContext);
	if (editor === undefined)
		throw new Error("@esteira/editor: a block is rendered outside SpecEditor");
	return editor;
}

/** Hands an operation over the pipe at base to the editor: the root as it is, an inline pipe written back in place. */
export function useApplyAt(base: string): (result: EditResult) => void {
	const editor = useEditor();
	return (result) => {
		if (base === "") return editor.apply(result);
		if (result.issues.length > 0) return editor.refuse(result.issues);
		editor.commit(setAt(editor.spec, base, result.spec));
	};
}

/** Writes value at pointer of the spec (undefined removes the key). */
export function useSetField(): (pointer: string, value: unknown) => void {
	const editor = useEditor();
	return (pointer, value) => editor.commit(setAt(editor.spec, pointer, value));
}
