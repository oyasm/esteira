/**
 * WaitCard: one wait a run is suspended at, with the form (or the JSON textarea) for its answer and the
 * Approve and Reject buttons. Layer: dashboard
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

/** A wait, with what it carries (path, data) and the controls to answer it. */
export function WaitCard({
	wait,
	schema,
	approvePayload,
	rejectPayload,
	busy,
	answer,
}: WaitCardProps) {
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
	return (
		<div className="ed-wait">
			<strong>{wait.path}</strong>
			{wait.data !== undefined && <pre>{show(wait.data)}</pre>}
			{asForm ? (
				<SchemaForm
					schema={schema}
					values={values}
					onChange={setValues}
					idPrefix={wait.token}
				/>
			) : (
				<div className="ed-field">
					<label htmlFor={`${wait.token}-json`}>Answer (JSON)</label>
					<textarea
						id={`${wait.token}-json`}
						rows={3}
						value={text}
						onChange={(e) => setText(e.target.value)}
					/>
				</div>
			)}
			{problem && (
				<p className="ed-error" role="alert">
					{problem}
				</p>
			)}
			<div className="ed-buttons">
				<button
					type="button"
					className="ed-primary"
					disabled={busy}
					onClick={() =>
						submit(approvePayload, (form) => overlay(form, approvePayload))
					}
				>
					Approve
				</button>
				<button
					type="button"
					disabled={busy}
					onClick={() =>
						submit(rejectPayload, (form) => overlay(rejectPayload, form))
					}
				>
					Reject
				</button>
			</div>
		</div>
	);
}
