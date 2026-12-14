/**
 * The side panel of the selected block: retry, timeout, capture, codec and snapshot, each shown only when
 * the block takes it (asked of policyKeysOf, which holds that rule) and written through setPolicy. Layer: editor
 */
import {
	isRecord,
	type PolicyPatch,
	policyKeysOf,
	selectBlock,
	setPolicy,
} from "@esteira/ui-model";
import { useId } from "react";
import { useEditor } from "./context";
import { ExprEditor } from "./ExprEditor";
import { NameSelect, NumberField } from "./fields";

type Key = "retry" | "timeout" | "capture" | "codec" | "snapshot" | "settle";
const KEYS: readonly Key[] = [
	"retry",
	"timeout",
	"capture",
	"codec",
	"snapshot",
	"settle",
];

interface Props {
	readonly node: Record<string, unknown>;
	readonly patch: (patch: PolicyPatch) => void;
}

interface RetryFields {
	readonly times?: number | undefined;
	readonly delay?: number | undefined;
	readonly when?: string | undefined;
	/** A path or an expression over $output (polling); undefined: none. */
	readonly until?: unknown;
}

/** The retry key of the fields: none without times, and no delay, when or until key when they are empty. */
function retryOf(fields: RetryFields): PolicyPatch["retry"] {
	const { times, delay, when, until } = fields;
	if (times === undefined || times <= 0) return undefined;
	return {
		times,
		...(delay === undefined ? {} : { delay }),
		...(when === undefined ? {} : { when }),
		...(until === undefined ? {} : { until }),
	};
}

/** The until of a retry: off, or an expression over $output (the only path it reads). */
function Until(props: {
	readonly value: unknown;
	readonly onChange: (value: unknown) => void;
}) {
	const scopeId = useId();
	if (props.value === undefined)
		return (
			<button type="button" onClick={() => props.onChange("$output")}>
				retry until the output…
			</button>
		);
	return (
		<div className="until">
			<datalist id={scopeId}>
				<option value="$output" />
			</datalist>
			<ExprEditor
				label="until"
				value={props.value}
				scopeId={scopeId}
				onChange={props.onChange}
			/>
			<button type="button" onClick={() => props.onChange(undefined)}>
				remove until
			</button>
		</div>
	);
}

function Retry({ node, patch }: Props) {
	const { manifest } = useEditor();
	const retry = isRecord(node.retry) ? node.retry : {};
	const current: RetryFields = {
		times: typeof retry.times === "number" ? retry.times : undefined,
		delay: typeof retry.delay === "number" ? retry.delay : undefined,
		when: typeof retry.when === "string" ? retry.when : undefined,
		until: retry.until,
	};
	const set = (next: RetryFields) =>
		patch({ retry: retryOf({ ...current, ...next }) });
	return (
		<fieldset>
			<legend>retry</legend>
			<NumberField
				label="times"
				value={current.times}
				onChange={(times) => set({ times })}
			/>
			<NumberField
				label="delay (ms)"
				value={current.delay}
				onChange={(delay) => set({ delay })}
			/>
			<NameSelect
				label="when"
				value={current.when}
				names={manifest.retryWhen ?? []}
				none="(any error)"
				onChange={(when) => set({ when })}
			/>
			<Until value={current.until} onChange={(until) => set({ until })} />
		</fieldset>
	);
}

function Timeout({ node, patch }: Props) {
	const timeout = node.timeout;
	const ms =
		typeof timeout === "number"
			? timeout
			: isRecord(timeout)
				? timeout.ms
				: undefined;
	const settle = isRecord(timeout) && timeout.settle === true;
	const set = (nextMs: unknown, nextSettle: boolean) =>
		patch({
			timeout:
				typeof nextMs !== "number"
					? undefined
					: nextSettle
						? { ms: nextMs, settle: true }
						: nextMs,
		});
	return (
		<fieldset>
			<legend>timeout</legend>
			<NumberField
				label="ms"
				value={ms}
				onChange={(value) => set(value, settle)}
			/>
			<label className="field">
				<input
					type="checkbox"
					checked={settle}
					onChange={(event) => set(ms, event.target.checked)}
				/>
				<span>settle before retry</span>
			</label>
		</fieldset>
	);
}

function Switch(props: {
	readonly label: string;
	readonly on: boolean;
	readonly onChange: (on: boolean) => void;
}) {
	return (
		<label className="field">
			<input
				type="checkbox"
				checked={props.on}
				onChange={(event) => props.onChange(event.target.checked)}
			/>
			<span>{props.label}</span>
		</label>
	);
}

function Field({ name, ...props }: Props & { readonly name: Key }) {
	const { manifest } = useEditor();
	const { node, patch } = props;
	switch (name) {
		case "retry":
			return <Retry {...props} />;
		case "timeout":
			return <Timeout {...props} />;
		case "capture":
			return (
				<Switch
					label="capture values"
					on={node.capture !== false}
					onChange={(on) => patch({ capture: on ? undefined : false })}
				/>
			);
		case "snapshot":
			return (
				<Switch
					label="keep in snapshot"
					on={node.snapshot !== false}
					onChange={(on) => patch({ snapshot: on ? undefined : false })}
				/>
			);
		case "settle":
			return (
				<Switch
					label="settle: keep the outcome and go on"
					on={node.settle === true}
					onChange={(on) => patch({ settle: on ? true : undefined })}
				/>
			);
		case "codec":
			return (
				<NameSelect
					label="codec"
					value={typeof node.codec === "string" ? node.codec : undefined}
					names={manifest.codecs ?? []}
					none="(none)"
					onChange={(codec) => patch({ codec })}
				/>
			);
	}
}

/** The policy of the selected block; nothing to edit when no block is selected or it takes no policy. */
export function PolicyPanel() {
	const editor = useEditor();
	const pointer = editor.selected;
	const block =
		pointer === undefined ? undefined : selectBlock(editor.spec, pointer);
	const node = block?.value;
	if (pointer === undefined || block === undefined || !isRecord(node))
		return (
			<aside className="policy">
				<p className="hint">
					Select a block (its "policy" button) to edit its policy.
				</p>
			</aside>
		);
	const takes = policyKeysOf(block.kind);
	// The settle of a map settles its items: it is edited with its concurrency, on the block.
	const keys = KEYS.filter(
		(key) => takes.includes(key) && !(key === "settle" && block.kind === "map"),
	);
	const patch = (next: PolicyPatch) =>
		editor.apply(setPolicy(editor.spec, pointer, next));
	return (
		<aside className="policy" data-pointer={pointer}>
			<h3>
				{block.kind} <code>{pointer}</code>
			</h3>
			{keys.length === 0 ? (
				<p className="hint">A {block.kind} takes no policy.</p>
			) : null}
			{keys.map((key) => (
				<Field key={key} name={key} node={node} patch={patch} />
			))}
		</aside>
	);
}
