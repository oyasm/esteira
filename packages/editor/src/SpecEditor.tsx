/**
 * The editor: a controlled component whose state is the spec. It validates the spec on every render
 * (validateSpecWith of the model), places the issues on the blocks by pointer, draws the column and the
 * policy panel, and hands every change to onChange as a new spec. Layer: editor
 */
import type { PipeSpec, SpecIssue } from "esteira/spec";
import {
	blocksOf,
	type EditResult,
	type RegistryManifest,
	validateSpecWith,
} from "esteira-ui-model";
import { useMemo, useState } from "react";
import { type Editor, EditorContext } from "./context";
import { CommitText } from "./fields";
import { placeIssues } from "./issues";
import { setAt } from "./json";
import { copySpec, downloadSpec } from "./output";
import { PolicyPanel } from "./PolicyPanel";
import { StageList } from "./StageList";

/** The props of SpecEditor: the spec is the state, onChange gets every new one. */
export interface SpecEditorProps {
	readonly spec: PipeSpec;
	/** What the editor knows of the registry: function, pipe, codec and retry condition names, with schemas. */
	readonly manifest: RegistryManifest;
	readonly onChange: (spec: PipeSpec) => void;
}

function IssueList(props: {
	readonly title: string;
	readonly issues: readonly SpecIssue[];
	readonly className: string;
}) {
	if (props.issues.length === 0) return null;
	return (
		<div className={props.className} role="status">
			<strong>{props.title}</strong>
			<ul>
				{props.issues.map((issue) => (
					<li key={`${issue.code}${issue.pointer}${issue.message}`}>
						<code>{issue.pointer || "/"}</code> {issue.message}
					</li>
				))}
			</ul>
		</div>
	);
}

function Toolbar(props: {
	readonly spec: PipeSpec;
	readonly onRename: (name: string) => void;
}) {
	const [copied, setCopied] = useState(false);
	return (
		<header className="editor-toolbar">
			<CommitText
				label="pipe name"
				className="pipe-name"
				value={props.spec.name}
				onCommit={props.onRename}
			/>
			<button
				type="button"
				onClick={() => void copySpec(props.spec).then(setCopied)}
			>
				{copied ? "copied" : "copy JSON"}
			</button>
			<button type="button" onClick={() => downloadSpec(props.spec)}>
				download
			</button>
		</header>
	);
}

function useEditorState(props: SpecEditorProps): Editor {
	const { spec, manifest, onChange } = props;
	const [selected, select] = useState<string>();
	const [refused, setRefused] = useState<readonly SpecIssue[]>([]);
	const layout = useMemo(() => blocksOf(spec), [spec]);
	const issues = useMemo(
		() => validateSpecWith(spec, manifest),
		[spec, manifest],
	);
	const placed = useMemo(
		() =>
			placeIssues(
				issues,
				layout.map((block) => block.pointer),
			),
		[issues, layout],
	);
	const kinds = useMemo(
		() => new Map(layout.map((block) => [block.pointer, block.kind])),
		[layout],
	);
	const commit = (next: PipeSpec) => {
		setRefused([]);
		onChange(next);
	};
	return {
		spec,
		manifest,
		allIssues: issues,
		issues: placed,
		refused,
		kinds,
		selected,
		select,
		commit,
		apply: (result: EditResult) =>
			result.issues.length > 0
				? setRefused(result.issues)
				: commit(result.spec),
		refuse: setRefused,
	};
}

/**
 * A block editor of a JSON spec: one block per node, in a vertical column. An invalid spec stays
 * editable; its issues show on the blocks they point at.
 */
export function SpecEditor(props: SpecEditorProps) {
	const state = useEditorState(props);
	return (
		<EditorContext.Provider value={state}>
			<div className="esteira-editor">
				<Toolbar
					spec={props.spec}
					onRename={(name) => state.commit(setAt(props.spec, "/name", name))}
				/>
				<IssueList
					title="Not applied"
					issues={state.refused}
					className="refused"
				/>
				<IssueList
					title={`${state.allIssues.length} issue(s) in the spec`}
					issues={state.allIssues}
					className="spec-issues"
				/>
				<div className="editor-body">
					<main className="column">
						<StageList pipe={props.spec} base="" />
					</main>
					<PolicyPanel />
				</div>
			</div>
		</EditorContext.Provider>
	);
}
