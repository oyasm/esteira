/**
 * The buttons of a stage: move up and down, remove, wrap with the next one in parallel, unwrap a parallel
 * stage, convert a step to a map. Each one is an operation of the model. Layer: editor
 */
import type { PipeSpec } from "esteira/spec";
import {
	convertToMap,
	type EditResult,
	moveStage,
	removeStage,
	unwrapParallel,
	wrapInParallel,
} from "esteira-ui-model";
import { useApplyAt } from "./context";
import { branchesOf } from "./parallel";

interface Action {
	readonly text: string;
	readonly label: string;
	readonly shown: boolean;
	readonly enabled: boolean;
	readonly run: () => EditResult;
}

function actionsOf(pipe: PipeSpec, index: number): Action[] {
	const stage = pipe.stages[index];
	const parallel = stage !== undefined && branchesOf(stage) !== undefined;
	const last = pipe.stages.length - 1;
	return [
		{
			text: "↑",
			label: `move ${index} up`,
			shown: true,
			enabled: index > 0,
			run: () => moveStage(pipe, index, index - 1),
		},
		{
			text: "↓",
			label: `move ${index} down`,
			shown: true,
			enabled: index < last,
			run: () => moveStage(pipe, index, index + 1),
		},
		{
			text: "remove",
			label: `remove ${index}`,
			shown: true,
			enabled: true,
			run: () => removeStage(pipe, index),
		},
		{
			text: "wrap with next in parallel",
			label: `wrap ${index} with next`,
			shown: index < last,
			enabled: true,
			run: () => wrapInParallel(pipe, [index, index + 1]),
		},
		{
			text: "unwrap",
			label: `unwrap ${index}`,
			shown: parallel,
			enabled: true,
			run: () => unwrapParallel(pipe, index),
		},
		{
			text: "convert to map",
			label: `convert ${index} to map`,
			shown: !parallel,
			enabled: true,
			run: () => convertToMap(pipe, index, "$input"),
		},
	];
}

export function StageActions(props: {
	readonly pipe: PipeSpec;
	readonly base: string;
	readonly index: number;
}) {
	const apply = useApplyAt(props.base);
	return (
		<div className="stage-actions">
			{actionsOf(props.pipe, props.index)
				.filter((action) => action.shown)
				.map((action) => (
					<button
						key={action.label}
						type="button"
						aria-label={action.label}
						disabled={!action.enabled}
						onClick={() => apply(action.run())}
					>
						{action.text}
					</button>
				))}
		</div>
	);
}
