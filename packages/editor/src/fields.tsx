/**
 * Small controlled fields of the blocks: a text that commits on blur or Enter, a number, a select of
 * names, the text of a template with $path suggestions and the datalist those suggestions come from.
 * Layer: editor
 */
import { type KeyboardEvent, useState } from "react";
import { readTemplate, templateText } from "./template-text";

/** The draft of a field while it is being typed; null shows the value of the spec. */
export function useDraft(): [string | null, (draft: string | null) => void] {
	return useState<string | null>(null);
}

const onEnter =
	(commit: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") commit();
	};

/** A text committed on blur or Enter (a step name, a case key), so a half-typed value is never handed on. */
export function CommitText(props: {
	readonly label: string;
	readonly value: string;
	readonly onCommit: (value: string) => void;
	readonly className?: string;
}) {
	const [draft, setDraft] = useDraft();
	const commit = () => {
		if (draft !== null && draft !== props.value) props.onCommit(draft);
		setDraft(null);
	};
	return (
		<input
			aria-label={props.label}
			className={props.className}
			value={draft ?? props.value}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={commit}
			onKeyDown={onEnter(commit)}
		/>
	);
}

/** An optional number: empty removes it. */
export function NumberField(props: {
	readonly label: string;
	readonly value: unknown;
	readonly onChange: (value: number | undefined) => void;
}) {
	const shown = typeof props.value === "number" ? String(props.value) : "";
	return (
		<label className="field">
			<span>{props.label}</span>
			<input
				type="number"
				value={shown}
				onChange={(event) => {
					const text = event.target.value;
					props.onChange(text === "" ? undefined : Number(text));
				}}
			/>
		</label>
	);
}

/** A select of names; the empty option (when given) means none, and an unknown current name stays listed. */
export function NameSelect(props: {
	readonly label: string;
	readonly value: string | undefined;
	readonly names: readonly string[];
	readonly none?: string;
	readonly onChange: (value: string | undefined) => void;
}) {
	const current = props.value ?? "";
	const names =
		current === "" || props.names.includes(current)
			? props.names
			: [current, ...props.names];
	return (
		<label className="field">
			<span>{props.label}</span>
			<select
				value={current}
				onChange={(event) => props.onChange(event.target.value || undefined)}
			>
				{props.none === undefined ? null : (
					<option value="">{props.none}</option>
				)}
				{names.map((name) => (
					<option key={name} value={name}>
						{name}
					</option>
				))}
			</select>
		</label>
	);
}

/** The $paths a block can read, for the list attribute of its fields. */
export function ScopeList(props: {
	readonly id: string;
	readonly paths: readonly string[];
}) {
	return (
		<datalist id={props.id}>
			{props.paths.map((path) => (
				<option key={path} value={path} />
			))}
		</datalist>
	);
}

/** The text of a template ($path or JSON): a valid text is handed on as it is typed, an invalid one shows its error. */
export function TemplateText(props: {
	readonly label: string;
	readonly value: unknown;
	readonly scopeId: string;
	readonly onChange: (value: unknown) => void;
}) {
	const [draft, setDraft] = useDraft();
	const read = draft === null ? undefined : readTemplate(draft);
	return (
		<label className="field template">
			<span>{props.label}</span>
			<input
				list={props.scopeId}
				placeholder="$path or JSON"
				value={draft ?? templateText(props.value)}
				onChange={(event) => {
					const text = event.target.value;
					setDraft(text);
					const next = readTemplate(text);
					if (next.ok) props.onChange(next.value);
				}}
				onBlur={() => {
					if (read?.ok !== false) setDraft(null);
				}}
			/>
			{read?.ok === false ? (
				<span className="field-error" role="alert">
					{read.message}
				</span>
			) : null}
		</label>
	);
}
