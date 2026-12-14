/**
 * One block of the column, 1:1 with a node of the spec: its kind, its name (renamed through the model),
 * its live issues, the undo attached to it and the body of its kind. Layer: editor
 */
import type { BlockKind } from "@esteira/ui-model";
import {
	isRecord,
	policyKeysOf,
	replaceNode,
	scopeAt,
	setPolicy,
} from "@esteira/ui-model";
import { type ReactNode, useId } from "react";
import { type NewKind, NODE_KINDS, newNode } from "./blocks";
import { MapBody, StrategyBody, WhenBody } from "./branches";
import { useEditor } from "./context";
import { CommitText, NameSelect, ScopeList } from "./fields";
import {
	type BodyProps,
	OpaqueBody,
	PipeBody,
	SleepBody,
	UseBody,
	ValueBody,
	WaitBody,
} from "./nodes";

const BODIES: Partial<Record<BlockKind, (props: BodyProps) => ReactNode>> = {
	use: UseBody,
	value: ValueBody,
	wait: WaitBody,
	sleep: SleepBody,
	pipe: PipeBody,
	when: WhenBody,
	map: MapBody,
	strategy: StrategyBody,
};

/** What a block is: where, which node, and its name when it is a step (a branch, a stage). */
export interface NodeBlockProps {
	readonly pointer: string;
	readonly node: unknown;
	readonly name?: string;
	readonly onRename?: (to: string) => void;
	/** The case or run this block is in, for a block with no name. */
	readonly lane?: string;
}

function KindSwitch(props: {
	readonly pointer: string;
	readonly kind: BlockKind;
}) {
	const editor = useEditor();
	const { manifest } = editor;
	return (
		<select
			aria-label="kind"
			value={props.kind}
			onChange={(event) => {
				const kind = NODE_KINDS.find(
					(candidate) => candidate === event.target.value,
				);
				if (kind)
					editor.apply(
						replaceNode(editor.spec, props.pointer, newNode(kind, manifest)),
					);
			}}
		>
			{props.kind === "opaque" ? <option value="opaque">opaque</option> : null}
			{NODE_KINDS.map((kind: NewKind) => (
				<option key={kind} value={kind}>
					{kind}
				</option>
			))}
		</select>
	);
}

/** The undo of a node, when its kind takes one (policyKeysOf, which reads the spec schema, knows which do). */
function UndoField(props: {
	readonly pointer: string;
	readonly kind: BlockKind;
	readonly node: Record<string, unknown>;
}) {
	const editor = useEditor();
	if (!policyKeysOf(props.kind).includes("undo")) return null;
	const undo =
		isRecord(props.node.undo) && typeof props.node.undo.use === "string"
			? props.node.undo.use
			: undefined;
	return (
		<div className="undo">
			<NameSelect
				label="undo"
				value={undo}
				names={Object.keys(editor.manifest.functions)}
				none="(none)"
				onChange={(use) =>
					editor.apply(
						setPolicy(editor.spec, props.pointer, {
							undo: use === undefined ? undefined : { use },
						}),
					)
				}
			/>
		</div>
	);
}

function Issues(props: { readonly pointer: string; readonly id: string }) {
	const { issues } = useEditor();
	const own = issues.get(props.pointer) ?? [];
	if (own.length === 0) return null;
	return (
		<div id={props.id} role="status">
			<ul className="block-issues">
				{own.map((issue) => (
					<li key={`${issue.code}${issue.pointer}${issue.message}`}>
						<code>{issue.code}</code> {issue.message}
					</li>
				))}
			</ul>
		</div>
	);
}

/** What names a block to someone who cannot see it: its step name, or its lane and place. */
function policyLabel(props: NodeBlockProps & { readonly kind: BlockKind }) {
	return props.name ?? `${props.lane ?? props.kind} at ${props.pointer || "/"}`;
}

function Head(props: NodeBlockProps & { readonly kind: BlockKind }) {
	const editor = useEditor();
	return (
		<div className="block-head">
			<span className={`kind kind-${props.kind}`}>{props.kind}</span>
			{props.name !== undefined && props.onRename ? (
				<CommitText
					label="step name"
					className="step-name"
					value={props.name}
					onCommit={props.onRename}
				/>
			) : (
				<KindSwitch pointer={props.pointer} kind={props.kind} />
			)}
			{props.lane === undefined ? null : (
				<span className="lane-name">{props.lane}</span>
			)}
			<button
				type="button"
				aria-label={`policy of ${policyLabel(props)}`}
				aria-pressed={editor.selected === props.pointer}
				onClick={() => editor.select(props.pointer)}
			>
				policy
			</button>
		</div>
	);
}

/** A block: head, issues, body, undo. A node that is not an object is shown as JSON. */
export function NodeBlock(props: NodeBlockProps) {
	const editor = useEditor();
	const scopeId = useId();
	const issuesId = useId();
	const kind = editor.kinds.get(props.pointer) ?? "opaque";
	const node = isRecord(props.node) ? props.node : {};
	const Body = BODIES[kind] ?? OpaqueBody;
	const paths = scopeAt(editor.spec, props.pointer, editor.manifest).map(
		(entry) => entry.path,
	);
	const issueCount = editor.issues.get(props.pointer)?.length ?? 0;
	const classes = ["block", `block-${kind}`];
	if (issueCount > 0) classes.push("invalid");
	if (editor.selected === props.pointer) classes.push("selected");
	return (
		<section
			className={classes.join(" ")}
			data-pointer={props.pointer}
			data-issues={issueCount}
			aria-describedby={issueCount > 0 ? issuesId : undefined}
		>
			<Head {...props} kind={kind} />
			<Issues pointer={props.pointer} id={issuesId} />
			<ScopeList id={scopeId} paths={paths} />
			<Body pointer={props.pointer} node={node} scopeId={scopeId} />
			<UndoField pointer={props.pointer} node={node} kind={kind} />
		</section>
	);
}
