/**
 * The field of a template (from, value, wait data): its text ($path or JSON), the switch of the template to
 * an expression ({ $expr }) and back, and, for an object, one row per key, each one a value or an
 * expression. Layer: editor
 */
import { ExprEditor } from "./ExprEditor";
import { TemplateText } from "./fields";
import {
	fromExprTemplate,
	hasTemplateKeys,
	isExprTemplate,
	toExprTemplate,
} from "./template-text";

interface TemplateProps {
	readonly label: string;
	readonly value: unknown;
	readonly scopeId: string;
	readonly onChange: (value: unknown) => void;
}

function Switch(props: {
	readonly label: string;
	readonly onClick: () => void;
	readonly to: string;
}) {
	return (
		<button
			type="button"
			className="template-switch"
			aria-label={`${props.label}: ${props.to}`}
			onClick={props.onClick}
		>
			{props.to}
		</button>
	);
}

/** A template value or, as { $expr }, an expression; a switch goes from one to the other. */
function TemplateValue(props: TemplateProps) {
	if (isExprTemplate(props.value)) {
		const value = props.value;
		return (
			<div className="template-value expression">
				<ExprEditor
					label={`${props.label} (expression)`}
					value={value.$expr}
					scopeId={props.scopeId}
					onChange={(next) => props.onChange({ $expr: next })}
				/>
				<Switch
					label={props.label}
					to="as value"
					onClick={() => props.onChange(fromExprTemplate(value))}
				/>
			</div>
		);
	}
	return (
		<div className="template-value">
			<TemplateText {...props} />
			<Switch
				label={props.label}
				to="as expression"
				onClick={() => props.onChange(toExprTemplate(props.value))}
			/>
		</div>
	);
}

/** A template field: the template as a whole, then, for an object, its keys one by one. */
export function TemplateField(props: TemplateProps) {
	const value = props.value;
	return (
		<div className="template-field">
			<TemplateValue {...props} />
			{hasTemplateKeys(value) ? (
				<div className="template-keys">
					{Object.entries(value).map(([key, item]) => (
						<TemplateValue
							key={key}
							label={key}
							value={item}
							scopeId={props.scopeId}
							onChange={(next) => {
								const { [key]: _old, ...rest } = value;
								props.onChange(
									next === undefined ? rest : { ...value, [key]: next },
								);
							}}
						/>
					))}
				</div>
			) : null}
		</div>
	);
}
