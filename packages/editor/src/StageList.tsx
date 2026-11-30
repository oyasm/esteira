/**
 * The vertical column of a pipe (the root or an inline one): its stages in order, reordered by drag and
 * drop (or the buttons of each stage), with an insert bar between stages; a parallel stage draws one lane
 * per branch. Every change is an operation of the model. Layer: editor
 */
import type { PipeSpec } from "@esteira/core/spec";
import {
	childPointer,
	insertStage,
	isPipeSpec,
	moveStage,
	renameStep,
	type StageSpec,
} from "@esteira/ui-model";
import { type DragEvent, type RefObject, useRef, useState } from "react";
import { type NewKind, NODE_KINDS, newStage } from "./blocks";
import { useApplyAt, useEditor } from "./context";
import { NodeBlock } from "./NodeBlock";
import { branchesOf, ParallelLanes } from "./parallel";
import { StageActions } from "./stage-actions";

type Insertable = NewKind | "parallel";
const KINDS: readonly Insertable[] = [...NODE_KINDS, "parallel"];

function InsertBar(props: {
	readonly index: number;
	readonly onInsert: (kind: Insertable) => void;
}) {
	const [kind, setKind] = useState<Insertable>("use");
	return (
		<li className="insert">
			<select
				aria-label={`kind to insert at ${props.index}`}
				value={kind}
				onChange={(event) =>
					setKind(
						KINDS.find((candidate) => candidate === event.target.value) ??
							"use",
					)
				}
			>
				{KINDS.map((candidate) => (
					<option key={candidate} value={candidate}>
						{candidate}
					</option>
				))}
			</select>
			<button
				type="button"
				aria-label={`insert at ${props.index}`}
				onClick={() => props.onInsert(kind)}
			>
				+ insert
			</button>
		</li>
	);
}

interface RowProps {
	readonly pipe: PipeSpec;
	readonly base: string;
	readonly index: number;
	/** The index of the stage being dragged in this column. */
	readonly dragging: RefObject<number | undefined>;
}

/**
 * Drag and drop of a stage: only the handle is draggable (the fields inside a stage stay selectable and
 * editable), the whole row takes the drop. The dragged index is kept in a ref, so no dataTransfer format is needed.
 */
function useDrag(props: RowProps) {
	const apply = useApplyAt(props.base);
	const own = (handler: () => void) => (event: DragEvent) => {
		event.stopPropagation();
		handler();
	};
	return {
		handle: {
			draggable: true,
			onDragStart: own(() => {
				props.dragging.current = props.index;
			}),
		},
		target: {
			onDragOver: (event: DragEvent) => event.preventDefault(),
			onDrop: own(() => {
				const from = props.dragging.current;
				props.dragging.current = undefined;
				if (from !== undefined && from !== props.index)
					apply(moveStage(props.pipe, from, props.index));
			}),
		},
	};
}

function StageRow(props: RowProps) {
	const apply = useApplyAt(props.base);
	const drag = useDrag(props);
	const stage = props.pipe.stages[props.index];
	if (stage === undefined) return null;
	const pointer = childPointer(childPointer(props.base, "stages"), props.index);
	const branches = branchesOf(stage);
	return (
		<li className="stage" data-stage={props.index} {...drag.target}>
			<span
				className="drag-handle"
				aria-hidden="true"
				title="drag to reorder"
				{...drag.handle}
			>
				⠿
			</span>
			<StageActions pipe={props.pipe} base={props.base} index={props.index} />
			{branches === undefined ? (
				Object.entries(stage).map(([name, node]) => (
					<NodeBlock
						key={name}
						pointer={childPointer(pointer, name)}
						node={node}
						name={name}
						onRename={(to) => apply(renameStep(props.pipe, name, to))}
					/>
				))
			) : (
				<ParallelLanes
					pipe={props.pipe}
					pointer={pointer}
					index={props.index}
					stage={stage}
					branches={branches}
					base={props.base}
				/>
			)}
		</li>
	);
}

const keyOf = (stage: StageSpec) =>
	Object.keys(branchesOf(stage) ?? stage).join("|");

/** The column of a pipe; base is the pointer of the pipe in the spec ("" for the root). */
export function StageList(props: {
	readonly pipe: unknown;
	readonly base: string;
}) {
	const { manifest } = useEditor();
	const apply = useApplyAt(props.base);
	const dragging = useRef<number | undefined>(undefined);
	const pipe = props.pipe;
	if (!isPipeSpec(pipe)) return null;
	const insert = (index: number) => (kind: Insertable) =>
		apply(insertStage(pipe, index, newStage(pipe, kind, manifest)));
	return (
		<ol className="stages" data-pipe={props.base}>
			<InsertBar index={0} onInsert={insert(0)} />
			{pipe.stages.flatMap((stage, index) => [
				<StageRow
					key={keyOf(stage)}
					pipe={pipe}
					base={props.base}
					index={index}
					dragging={dragging}
				/>,
				<InsertBar
					key={`insert-${keyOf(stage)}`}
					index={index + 1}
					onInsert={insert(index + 1)}
				/>,
			])}
		</ol>
	);
}
