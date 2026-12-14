/**
 * The expression editor: a text field read with parseExpr (an error shows its position) over a builder
 * of operators and operands, whose paths are suggested from the scope of the block. Layer: editor
 */
import {
	build,
	convert,
	EXPR_OPS,
	type ExprOp,
	isList,
	literalText,
	operandsOf,
	opOf,
	readLiteral,
} from "./expr-model";
import { exprToText, readExprText } from "./expr-text";
import { useDraft } from "./fields";

interface ExprProps {
	readonly value: unknown;
	readonly scopeId: string;
	readonly onChange: (value: unknown) => void;
}

const DEFAULT_PATH = "$input";

/** Where a syntax error is: the text with a caret under the position. */
function ErrorAt(props: {
	readonly text: string;
	readonly position: number;
	readonly message: string;
}) {
	return (
		<div className="expr-error" role="alert">
			<pre>{`${props.text}\n${" ".repeat(props.position)}^`}</pre>
			<span>{props.message}</span>
		</div>
	);
}

/** The text form: handed on when it parses; while it does not, the spec keeps the last valid expression. */
function ExprText(props: ExprProps) {
	const [draft, setDraft] = useDraft();
	const printed = exprToText(props.value);
	const read = draft === null ? undefined : readExprText(draft);
	return (
		<div className="expr-text">
			<input
				aria-label="expression"
				list={props.scopeId}
				placeholder={
					printed === undefined
						? "(edited in the builder)"
						: "$total > 100 && $user.vip"
				}
				value={draft ?? printed ?? ""}
				onChange={(event) => {
					const text = event.target.value;
					setDraft(text);
					const next = readExprText(text);
					if (next.ok) props.onChange(next.expr);
				}}
				onBlur={() => {
					if (read?.ok !== false) setDraft(null);
				}}
			/>
			{read !== undefined && !read.ok && draft !== null ? (
				<ErrorAt text={draft} position={read.position} message={read.message} />
			) : null}
		</div>
	);
}

function OpSelect(props: {
	readonly op: ExprOp;
	readonly onChange: (op: ExprOp) => void;
}) {
	return (
		<select
			aria-label="operator"
			value={props.op}
			onChange={(event) => {
				const entry = EXPR_OPS.find(
					(candidate) => candidate.op === event.target.value,
				);
				if (entry) props.onChange(entry.op);
			}}
		>
			{EXPR_OPS.map((entry) => (
				<option key={entry.op} value={entry.op}>
					{entry.label}
				</option>
			))}
		</select>
	);
}

function Leaf(props: ExprProps & { readonly op: ExprOp }) {
	if (props.op === "literal")
		return (
			<input
				aria-label="value"
				value={literalText(props.value)}
				onChange={(event) => props.onChange(readLiteral(event.target.value))}
			/>
		);
	const path = props.op === "exists" ? operandsOf(props.value)[0] : props.value;
	return (
		<input
			aria-label="path"
			list={props.scopeId}
			value={typeof path === "string" ? path : ""}
			onChange={(event) => {
				const text = event.target.value;
				props.onChange(props.op === "exists" ? build("exists", [text]) : text);
			}}
		/>
	);
}

function Operands(props: ExprProps & { readonly op: ExprOp }) {
	const operands = operandsOf(props.value);
	const replace = (index: number, next: unknown) =>
		props.onChange(build(props.op, operands.with(index, next)));
	const list = isList(props.op);
	const fresh = props.op === "coalesce" ? null : true;
	return (
		<div className={`expr-operands expr-${props.op}`}>
			{operands.map((operand, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: operands have no identity but their place
				<div className="expr-operand" key={index}>
					<ExprNode
						value={operand}
						scopeId={props.scopeId}
						onChange={(next) => replace(index, next)}
					/>
					{list ? (
						<button
							type="button"
							onClick={() =>
								props.onChange(build(props.op, operands.toSpliced(index, 1)))
							}
						>
							remove
						</button>
					) : null}
				</div>
			))}
			{list ? (
				<button
					type="button"
					onClick={() => props.onChange(build(props.op, [...operands, fresh]))}
				>
					add operand
				</button>
			) : null}
		</div>
	);
}

/** One node of the builder: its operator, then its operands (or the path or value it is). */
export function ExprNode(props: ExprProps) {
	const op = opOf(props.value);
	const leaf = op === "path" || op === "literal" || op === "exists";
	return (
		<div className="expr-node">
			<OpSelect
				op={op}
				onChange={(next) =>
					props.onChange(convert(props.value, next, DEFAULT_PATH))
				}
			/>
			{leaf ? <Leaf {...props} op={op} /> : <Operands {...props} op={op} />}
		</div>
	);
}

/** The editor of an Expr field (when, strategy, the items of a map). */
export function ExprEditor(props: ExprProps & { readonly label: string }) {
	return (
		<fieldset className="expr">
			<legend>{props.label}</legend>
			<ExprText {...props} />
			<ExprNode {...props} />
		</fieldset>
	);
}
