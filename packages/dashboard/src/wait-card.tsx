/**
 * WaitCard: one wait a run is suspended at, with the form (or the JSON textarea) for its answer and the
 * Approve and Reject buttons; a sleep shows when it wakes up and a Wake now button (a signal wakes it early). Layer: dashboard
 */
import { useState } from "react";
import { show } from "./format";
import {
	type FormValues,
	initialValues,
	isFormSchema,
	missingFields,
	SchemaForm,
} from "./schema-form";
import type { JSONSchema, RunRecord } from "./types";

type Wait = RunRecord["waits"][number];

/** Props of WaitCard. */
export interface WaitCardProps {
	/** The wait: its path, token and data. */
	wait: Wait;
	/** The schema of the answer, when the manifest has one. */
	schema?: JSONSchema;
	/** Sent by Approve when the form and the textarea add nothing; the form values are laid over it. */
	approvePayload: unknown;
	/** Sent by Reject; the form values lie under it. */
	rejectPayload: unknown;
	/** True while a request is in flight. */
	busy: boolean;
	/** Why the server refused the last answer (the validate of the wait threw); the run is still suspended. */
	refusal?: string;
	/** Sends the answer. */
	answer(wait: Wait, payload: unknown): void;
}

type Parsed = { payload: unknown } | { problem: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function parseText(text: string, fallback: unknown): Parsed {
	if (text.trim() === "") return { payload: fallback };
	try {
		return { payload: JSON.parse(text) };
	} catch {
		return { problem: "The answer is not valid JSON." };
	}
}

/** The values of a form, after the check of its required fields. */
function parseForm(schema: JSONSchema, values: FormValues): Parsed {
	const missing = missingFields(schema, values);
	if (missing.length > 0)
		return { problem: `Required: ${missing.join(", ")}.` };
	return { payload: values };
}

/** The fields of `top` laid over the fields of `bottom` (anything that is not an object counts as empty). */
function overlay(top: unknown, bottom: unknown): Record<string, unknown> {
	return { ...(isRecord(bottom) ? bottom : {}), ...(isRecord(top) ? top : {}) };
}

/** The answer being written: form values or JSON text, and how Approve and Reject turn it into a payload. */
function useAnswer(props: WaitCardProps) {
	const { wait, schema, approvePayload, rejectPayload, answer } = props;
	const asForm = schema !== undefined && isFormSchema(schema);
	const [values, setValues] = useState<FormValues>(() =>
		asForm ? initialValues(schema) : {},
	);
	const [text, setText] = useState("");
	const [problem, setProblem] = useState<string>();
	// Approve lays the form over the fixed decision, Reject lays the fixed decision over the form.
	const submit = (fixed: unknown, combine: (form: unknown) => unknown) => {
		const parsed = asForm ? parseForm(schema, values) : parseText(text, fixed);
		if ("problem" in parsed) return setProblem(parsed.problem);
		setProblem(undefined);
		answer(wait, asForm ? combine(parsed.payload) : parsed.payload);
	};
	return {
		form: asForm ? schema : undefined,
		values,
		setValues,
		text,
		setText,
		problem,
		approve: () =>
			submit(approvePayload, (form) => overlay(form, approvePayload)),
		reject: () => submit(rejectPayload, (form) => overlay(rejectPayload, form)),
	};
}

type Answer = ReturnType<typeof useAnswer>;

/** The form made from the schema, or the JSON textarea when there is none. */
function AnswerField({ draft, token }: { draft: Answer; token: string }) {
	if (draft.form)
		return (
			<SchemaForm
				schema={draft.form}
				values={draft.values}
				onChange={draft.setValues}
				idPrefix={token}
			/>
		);
	return (
		<div className="ed-field">
			<label htmlFor={`${token}-json`}>Answer (JSON)</label>
			<textarea
				id={`${token}-json`}
				rows={3}
				value={draft.text}
				onChange={(e) => draft.setText(e.target.value)}
			/>
		</div>
	);
}

/**
 * A wait, with what it carries (path, data) and the controls to answer it. A problem found here (a missing
 * field, bad JSON) or the refusal of the server shows under the field, and the answer is kept for a new try.
 */
export function WaitCard(props: WaitCardProps) {
	if (props.wait.until !== undefined)
		return <SleepCard {...props} until={props.wait.until} />;
	return <AnswerCard {...props} />;
}

/** A sleep: when it wakes up (the engine resumes the run then), and a button that wakes it now. */
function SleepCard(props: WaitCardProps & { until: number }) {
	const { wait, busy, refusal, answer, until } = props;
	return (
		<div className="ed-wait" data-sleep="">
			<strong>{wait.path}</strong>
			<p>
				Sleeps until{" "}
				<time dateTime={new Date(until).toISOString()}>
					{new Date(until).toISOString()}
				</time>
			</p>
			{refusal && (
				<p className="ed-error" role="alert">
					{refusal}
				</p>
			)}
			<div className="ed-buttons">
				<button
					type="button"
					className="ed-primary"
					disabled={busy}
					onClick={() => answer(wait, null)}
				>
					Wake now
				</button>
			</div>
		</div>
	);
}

/** A wait for a signal: its data, the answer field and Approve and Reject. */
function AnswerCard(props: WaitCardProps) {
	const { wait, busy, refusal } = props;
	const draft = useAnswer(props);
	const message = draft.problem ?? refusal;
	return (
		<div className="ed-wait">
			<strong>{wait.path}</strong>
			{wait.data !== undefined && <pre>{show(wait.data)}</pre>}
			<AnswerField draft={draft} token={wait.token} />
			{message && (
				<p className="ed-error" role="alert">
					{message}
				</p>
			)}
			<div className="ed-buttons">
				<button
					type="button"
					className="ed-primary"
					disabled={busy}
					onClick={draft.approve}
				>
					Approve
				</button>
				<button type="button" disabled={busy} onClick={draft.reject}>
					Reject
				</button>
			</div>
		</div>
	);
}
