/**
 * The bodies of the leaf blocks: use (function and from), value, wait (data, validate, deadline), pipe
 * (a registered pipe or an inline one, and from) and opaque (read only). Layer: editor
 */

import { childPointer, isRecord } from "@esteira/ui-model";
import { useEditor, useSetField } from "./context";
import { ExprEditor } from "./ExprEditor";
import { NameSelect, NumberField } from "./fields";
import { StageList } from "./StageList";
import { TemplateField } from "./TemplateField";

/** What every body gets: where its node is, the node, and the id of the $paths its fields suggest. */
export interface BodyProps {
	readonly pointer: string;
	readonly node: Record<string, unknown>;
	readonly scopeId: string;
}

const text = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

export function UseBody({ pointer, node, scopeId }: BodyProps) {
	const { manifest } = useEditor();
	const setField = useSetField();
	const name = text(node.use);
	const about = name === undefined ? undefined : manifest.functions[name];
	return (
		<div className="body use">
			<NameSelect
				label="function"
				value={name}
				names={Object.keys(manifest.functions)}
				onChange={(next) => setField(childPointer(pointer, "use"), next ?? "")}
			/>
			{about?.description ? <p className="hint">{about.description}</p> : null}
			<TemplateField
				label="from"
				value={node.from}
				scopeId={scopeId}
				onChange={(next) => setField(childPointer(pointer, "from"), next)}
			/>
		</div>
	);
}

export function ValueBody({ pointer, node, scopeId }: BodyProps) {
	const setField = useSetField();
	return (
		<div className="body value">
			<TemplateField
				label="value"
				value={node.value}
				scopeId={scopeId}
				onChange={(next) =>
					setField(childPointer(pointer, "value"), next ?? null)
				}
			/>
		</div>
	);
}

export function WaitBody({ pointer, node, scopeId }: BodyProps) {
	const { manifest } = useEditor();
	const setField = useSetField();
	const wait = isRecord(node.wait) ? node.wait : {};
	const at = childPointer(pointer, "wait");
	return (
		<div className="body wait">
			<TemplateField
				label="data"
				value={wait.data}
				scopeId={scopeId}
				onChange={(next) => setField(childPointer(at, "data"), next)}
			/>
			<NameSelect
				label="validate"
				value={text(wait.validate)}
				names={[
					...Object.keys(manifest.functions),
					...Object.keys(manifest.schemas ?? {}).filter(
						(name) => !Object.hasOwn(manifest.functions, name),
					),
				]}
				none="(none)"
				onChange={(next) => setField(childPointer(at, "validate"), next)}
			/>
			<NumberField
				label="deadline (ms)"
				value={wait.deadline}
				onChange={(next) => setField(childPointer(at, "deadline"), next)}
			/>
		</div>
	);
}

/** A sleep: ms from the suspension, or until a time read from the state (a path or an expression). */
export function SleepBody({ pointer, node, scopeId }: BodyProps) {
	const setField = useSetField();
	const sleep = isRecord(node.sleep) ? node.sleep : {};
	const at = childPointer(pointer, "sleep");
	const byTime = Object.hasOwn(sleep, "until");
	return (
		<div className="body sleep">
			<label className="field">
				<input
					type="checkbox"
					checked={byTime}
					onChange={(event) =>
						setField(
							at,
							event.target.checked ? { until: "$input" } : { for: 60_000 },
						)
					}
				/>
				<span>until a time from the state</span>
			</label>
			{byTime ? (
				<ExprEditor
					label="until"
					value={sleep.until}
					scopeId={scopeId}
					onChange={(next) => setField(childPointer(at, "until"), next)}
				/>
			) : (
				<NumberField
					label="for (ms)"
					value={sleep.for}
					onChange={(next) => setField(childPointer(at, "for"), next)}
				/>
			)}
		</div>
	);
}

const INLINE = { name: "inline", stages: [{ step: { value: null } }] };

export function PipeBody({ pointer, node, scopeId }: BodyProps) {
	const { manifest } = useEditor();
	const setField = useSetField();
	const at = childPointer(pointer, "pipe");
	const names = Object.keys(manifest.pipes ?? {});
	const inline = isRecord(node.pipe) && Array.isArray(node.pipe.stages);
	return (
		<div className="body pipe">
			<label className="field">
				<span>pipe</span>
				<select
					aria-label="pipe source"
					value={inline ? "inline" : "registered"}
					onChange={(event) =>
						setField(
							at,
							event.target.value === "inline" ? INLINE : (names[0] ?? ""),
						)
					}
				>
					<option value="registered">registered</option>
					<option value="inline">inline</option>
				</select>
			</label>
			{inline ? null : (
				<NameSelect
					label="name"
					value={text(node.pipe)}
					names={names}
					onChange={(next) => setField(at, next ?? "")}
				/>
			)}
			<TemplateField
				label="from"
				value={node.from}
				scopeId={scopeId}
				onChange={(next) => setField(childPointer(pointer, "from"), next)}
			/>
			{inline ? <StageList pipe={node.pipe} base={at} /> : null}
		</div>
	);
}

export function OpaqueBody({ node }: BodyProps) {
	return (
		<div className="body opaque">
			<p className="hint">
				Written by toJSON for what JSON cannot say; fromJSON refuses it.
			</p>
			<pre>{JSON.stringify(node, null, 2)}</pre>
		</div>
	);
}
