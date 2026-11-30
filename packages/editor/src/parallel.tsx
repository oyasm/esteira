/**
 * A parallel stage: one lane per branch (renamed through the model), its concurrency and settle, and
 * buttons to add and remove branches. Layer: editor
 */
import type { PipeSpec } from "esteira/spec";
import { renameStep, type StageSpec } from "esteira-ui-model";
import { freeName } from "./blocks";
import { Limits } from "./branches";
import { useApplyAt, useEditor } from "./context";
import { childPointer, isRecord, setAt } from "./json";
import { NodeBlock } from "./NodeBlock";

/** The branches of a parallel stage; undefined for a stage of one step. */
export const branchesOf = (stage: StageSpec) =>
	isRecord(stage.parallel) ? stage.parallel : undefined;

const without = (record: Record<string, unknown>, name: string) =>
	Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));

export function ParallelLanes(props: {
	readonly pipe: PipeSpec;
	readonly pointer: string;
	readonly stage: StageSpec;
	readonly branches: Record<string, unknown>;
	readonly base: string;
}) {
	const editor = useEditor();
	const apply = useApplyAt(props.base);
	const { pipe, branches } = props;
	const at = childPointer(props.pointer, "parallel");
	const setBranches = (next: Record<string, unknown>) =>
		editor.commit(setAt(editor.spec, at, next));
	const added = () => ({
		...branches,
		[freeName(pipe, "branch")]: { value: null },
	});
	return (
		<section className="block block-parallel" data-pointer={props.pointer}>
			<div className="block-head">
				<span className="kind kind-parallel">parallel</span>
				<button type="button" onClick={() => setBranches(added())}>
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
							onClick={() => setBranches(without(branches, name))}
						>
							remove branch
						</button>
					</div>
				))}
			</div>
		</section>
	);
}
