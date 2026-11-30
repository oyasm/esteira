/**
 * The bodies of the blocks that hold other blocks: when (condition and run), map (items, limits and run)
 * and strategy (selector and one lane per case, plus otherwise). Layer: editor
 */
import { setPolicy } from "esteira-ui-model";
import { newNode } from "./blocks";
import { useEditor, useSetField } from "./context";
import { ExprEditor } from "./ExprEditor";
import { CommitText, NumberField } from "./fields";
import { childPointer, isRecord, renameKey } from "./json";
import { NodeBlock } from "./NodeBlock";
import type { BodyProps } from "./nodes";

export function WhenBody({ pointer, node, scopeId }: BodyProps) {
	const setField = useSetField();
	const key =
		node.run === undefined && node.then !== undefined ? "then" : "run";
	return (
		<div className="body when">
			<ExprEditor
				label="when"
				value={node.when}
				scopeId={scopeId}
				onChange={(next) => setField(childPointer(pointer, "when"), next)}
			/>
			<NodeBlock
				pointer={childPointer(pointer, key)}
				node={node[key]}
				lane={key}
			/>
		</div>
	);
}

/** The concurrency and settle of a map or a parallel stage, set through setPolicy of the model. */
export function Limits(props: {
	readonly pointer: string;
	readonly concurrency: unknown;
	readonly settle: unknown;
}) {
	const editor = useEditor();
	const patch = (next: { concurrency?: number; settle?: true }) =>
		editor.apply(setPolicy(editor.spec, props.pointer, next));
	return (
		<div className="limits">
			<NumberField
				label="concurrency"
				value={props.concurrency}
				onChange={(concurrency) => patch({ concurrency })}
			/>
			<label className="field">
				<input
					type="checkbox"
					checked={props.settle === true}
					onChange={(event) =>
						patch({ settle: event.target.checked ? true : undefined })
					}
				/>
				<span>settle</span>
			</label>
		</div>
	);
}

export function MapBody({ pointer, node, scopeId }: BodyProps) {
	const setField = useSetField();
	return (
		<div className="body map">
			<ExprEditor
				label="items"
				value={node.map}
				scopeId={scopeId}
				onChange={(next) => setField(childPointer(pointer, "map"), next)}
			/>
			<Limits
				pointer={pointer}
				concurrency={node.concurrency}
				settle={node.settle}
			/>
			<NodeBlock
				pointer={childPointer(pointer, "run")}
				node={node.run}
				lane="each item"
			/>
		</div>
	);
}

function freeKey(cases: Record<string, unknown>): string {
	let index = Object.keys(cases).length + 1;
	while (Object.hasOwn(cases, `case${index}`)) index++;
	return `case${index}`;
}

function CaseLane(props: {
	readonly pointer: string;
	readonly name: string;
	readonly cases: Record<string, unknown>;
}) {
	const editor = useEditor();
	const setField = useSetField();
	const casesAt = childPointer(props.pointer, "cases");
	const rename = (to: string) => {
		if (to === "" || Object.hasOwn(props.cases, to))
			return editor.refuse([
				{
					code: "invalid_shape",
					pointer: casesAt,
					message: `the case "${to}" cannot be used`,
				},
			]);
		setField(casesAt, renameKey(props.cases, props.name, to));
	};
	return (
		<div className="lane">
			<div className="lane-head">
				<CommitText
					label={`case ${props.name}`}
					value={props.name}
					onCommit={rename}
				/>
				<button
					type="button"
					onClick={() => setField(childPointer(casesAt, props.name), undefined)}
				>
					remove case
				</button>
			</div>
			<NodeBlock
				pointer={childPointer(casesAt, props.name)}
				node={props.cases[props.name]}
				lane={props.name}
			/>
		</div>
	);
}

function Otherwise(props: {
	readonly pointer: string;
	readonly node: Record<string, unknown>;
}) {
	const { manifest } = useEditor();
	const setField = useSetField();
	const at = childPointer(props.pointer, "otherwise");
	if (props.node.otherwise === undefined)
		return (
			<button
				type="button"
				onClick={() => setField(at, newNode("value", manifest))}
			>
				add otherwise
			</button>
		);
	return (
		<div className="lane">
			<div className="lane-head">
				<span>otherwise</span>
				<button type="button" onClick={() => setField(at, undefined)}>
					remove otherwise
				</button>
			</div>
			<NodeBlock pointer={at} node={props.node.otherwise} lane="otherwise" />
		</div>
	);
}

export function StrategyBody({ pointer, node, scopeId }: BodyProps) {
	const { manifest } = useEditor();
	const setField = useSetField();
	const cases = isRecord(node.cases) ? node.cases : {};
	return (
		<div className="body strategy">
			<ExprEditor
				label="strategy"
				value={node.strategy}
				scopeId={scopeId}
				onChange={(next) => setField(childPointer(pointer, "strategy"), next)}
			/>
			<div className="lanes">
				{Object.keys(cases).map((name) => (
					<CaseLane key={name} pointer={pointer} name={name} cases={cases} />
				))}
				<Otherwise pointer={pointer} node={node} />
			</div>
			<button
				type="button"
				onClick={() =>
					setField(childPointer(pointer, "cases"), {
						...cases,
						[freeKey(cases)]: newNode("value", manifest),
					})
				}
			>
				add case
			</button>
		</div>
	);
}
