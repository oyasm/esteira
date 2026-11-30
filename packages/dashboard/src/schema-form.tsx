/**
 * SchemaForm: a simple form for the answer of a wait, from a JSON Schema of an object whose fields are strings,
 * numbers, integers, booleans or enums. Anything else is not a form (isFormSchema): the caller falls back to a
 * JSON textarea. Layer: dashboard
 */
import type { JSONSchema } from "./types";

type Fields = Record<string, JSONSchema>;

/** The values a form has set: only the fields the user touched, or that have a default. */
export type FormValues = Record<string, unknown>;

const SIMPLE = ["string", "number", "integer", "boolean"];

function simple(field: JSONSchema): boolean {
	return (
		Array.isArray(field.enum) ||
		(typeof field.type === "string" && SIMPLE.includes(field.type))
	);
}

/** True when the schema is an object with at least one property and every property is a simple field. */
export function isFormSchema(schema: JSONSchema): boolean {
	const fields = Object.values(schema.properties ?? {});
	return schema.type === "object" && fields.length > 0 && fields.every(simple);
}

/** The defaults of a schema, as the initial values of its form. */
export function initialValues(schema: JSONSchema): FormValues {
	const values: FormValues = {};
	for (const [name, field] of Object.entries(schema.properties ?? {}))
		if (field.default !== undefined) values[name] = field.default;
	return values;
}

/** The required fields that have no value yet. */
export function missingFields(
	schema: JSONSchema,
	values: FormValues,
): string[] {
	return (schema.required ?? []).filter(
		(name) => values[name] === undefined || values[name] === "",
	);
}

interface FieldProps {
	name: string;
	field: JSONSchema;
	required: boolean;
	value: unknown;
	set(value: unknown): void;
}

function Control({ name, field, value, set }: Omit<FieldProps, "required">) {
	if (Array.isArray(field.enum)) {
		return (
			<select
				id={name}
				value={String(value ?? "")}
				onChange={(e) =>
					set(field.enum?.find((o) => String(o) === e.target.value))
				}
			>
				<option value="" />
				{field.enum.map((option) => (
					<option key={String(option)} value={String(option)}>
						{String(option)}
					</option>
				))}
			</select>
		);
	}
	if (field.type === "boolean")
		return (
			<input
				id={name}
				type="checkbox"
				checked={value === true}
				onChange={(e) => set(e.target.checked)}
			/>
		);
	const numeric = field.type === "number" || field.type === "integer";
	return (
		<input
			id={name}
			type={numeric ? "number" : "text"}
			value={String(value ?? "")}
			onChange={(e) => set(numeric ? numberOf(e.target.value) : e.target.value)}
		/>
	);
}

/** "" is no value; a number is a number; text that is not a number is kept as it is, for the server to refuse. */
function numberOf(text: string): unknown {
	if (text === "") return undefined;
	const parsed = Number(text);
	return Number.isNaN(parsed) ? text : parsed;
}

function Field(props: FieldProps) {
	const label = props.field.title ?? props.name;
	return (
		<div className="ed-field">
			<label htmlFor={props.name}>
				{props.required ? `${label} *` : label}
			</label>
			<Control {...props} />
			{props.field.description && (
				<span className="ed-muted">{props.field.description}</span>
			)}
		</div>
	);
}

/** Props of SchemaForm. */
export interface SchemaFormProps {
	/** An object schema accepted by isFormSchema. */
	schema: JSONSchema;
	/** The values so far. */
	values: FormValues;
	/** Called with the new values when a field changes. */
	onChange(values: FormValues): void;
	/** Prefix of the field ids, so two forms on a page do not share them. */
	idPrefix: string;
}

/** One labelled control per property of the schema. */
export function SchemaForm({
	schema,
	values,
	onChange,
	idPrefix,
}: SchemaFormProps) {
	const fields: Fields = schema.properties ?? {};
	return (
		<>
			{Object.entries(fields).map(([name, field]) => (
				<Field
					key={name}
					name={`${idPrefix}-${name}`}
					field={field}
					required={schema.required?.includes(name) ?? false}
					value={values[name]}
					set={(value) => onChange({ ...values, [name]: value })}
				/>
			))}
		</>
	);
}
