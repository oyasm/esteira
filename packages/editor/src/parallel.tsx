/**
 * A parallel stage: one lane per branch (renamed through the model), its concurrency, settle and needs, and
 * buttons to add and remove branches. Layer: editor
 */
import type { PipeSpec } from "@esteira/core/spec";
import {
	addBranch,
	childPointer,
	isRecord,
	removeBranch,
	renameStep,
	type StageSpec,
	setNeeds,
} from "@esteira/ui-model";
import { Limits } from "./branches";
import { useApplyAt, useEditor } from "./context";
import { NodeBlock } from "./NodeBlock";

/** The branches of a parallel stage; undefined for a stage of one step. */
export const branchesOf = (stage: StageSpec) =>
	isRecord(stage.parallel) ? stage.parallel : undefined;

function needsOf(stage: StageSpec): Record<string, unknown> {
	const needs: unknown = stage.needs;
	return isRecord(needs) ? needs : {};
}

/** The siblings a branch waits for, as checkboxes; the change goes through setNeeds of the model. */
function NeedsField(props: {
	readonly pointer: string;
	readonly name: string;
	readonly branches: readonly string[];
	readonly needs: unknown;
}) {
	const editor = useEditor();
	const others = props.branches.filter((branch) => branch !== props.name);
	if (others.length === 0) return null;
	const chosen = Array.isArray(props.needs)
		? props.needs.filter((need) => typeof need === "string")
		: [];
	const toggle = (other: string, on: boolean) => {
		const next = on ? [...chosen, other] : chosen.filter((n) => n !== other);
		editor.apply(
			setNeeds(
				editor.spec,
				props.pointer,
				props.name,
				props.branches.filter((branch) => next.includes(branch)),
			),
		);
	};
	return (
		<fieldset className="needs" aria-label={`needs of ${props.name}`}>
			<legend>needs</legend>
			{others.map((other) => (
				<label className="field" key={other}>
					<input
						type="checkbox"
						checked={chosen.includes(other)}
						onChange={(event) => toggle(other, event.target.checked)}
					/>
					<span>{other}</span>
				</label>
			))}
		</fieldset>
	);
}

export function ParallelLanes(props: {
	readonly pipe: PipeSpec;
	readonly pointer: string;
	readonly index: number;
	readonly stage: StageSpec;
	readonly branches: Record<string, unknown>;
	readonly base: string;
}) {
	const apply = useApplyAt(props.base);
	const { pipe, branches } = props;
	const at = childPointer(props.pointer, "parallel");
	return (
		<section className="block block-parallel" data-pointer={props.pointer}>
			<div className="block-head">
				<span className="kind kind-parallel">parallel</span>
				<button
					type="button"
					onClick={() => apply(addBranch(pipe, props.index))}
				>
					add branch
				</button>
			</div>
			<Limits
				pointer={props.pointer}
				concurrency={props.stage.concurrency}
				settle={props.stage.settle}
			/>
			<div className="lanes">
				{Object.entries(branches).map(([name, node]) => (
					<div className="lane" key={name}>
						<NodeBlock
							pointer={childPointer(at, name)}
							node={node}
							name={name}
							lane={name}
							onRename={(to) => apply(renameStep(pipe, name, to))}
						/>
						<NeedsField
							pointer={props.pointer}
							name={name}
							branches={Object.keys(branches)}
							needs={needsOf(props.stage)[name]}
						/>
						<button
							type="button"
							aria-label={`remove branch ${name}`}
							onClick={() => apply(removeBranch(pipe, props.index, name))}
						>
							remove branch
						</button>
					</div>
				))}
			</div>
		</section>
	);
}
