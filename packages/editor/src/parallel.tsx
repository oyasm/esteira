/**
 * A parallel stage: one lane per branch (renamed through the model), its concurrency and settle, and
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
} from "@esteira/ui-model";
import { Limits } from "./branches";
import { useApplyAt } from "./context";
import { NodeBlock } from "./NodeBlock";

/** The branches of a parallel stage; undefined for a stage of one step. */
export const branchesOf = (stage: StageSpec) =>
	isRecord(stage.parallel) ? stage.parallel : undefined;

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
