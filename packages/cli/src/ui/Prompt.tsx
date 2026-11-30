/**
 * A line of JSON: typed with a cursor, checked on enter (parse errors and the caller's check stay under the
 * field until fixed), esc skips. Layer: cli
 */
import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import type { Session } from "../session";

export interface PromptAnswer {
	readonly value: unknown;
	readonly empty?: boolean;
}

export interface PromptProps {
	readonly s: Session;
	readonly title: string;
	readonly detail?: readonly string[];
	readonly allowEmpty?: boolean;
	/** Plain text, not JSON. */
	readonly text?: boolean;
	readonly check?: (value: unknown) => string | undefined;
	readonly onDone: (answer: PromptAnswer | undefined) => void;
}

export function Prompt({
	s,
	title,
	detail = [],
	allowEmpty,
	text: plainText,
	check,
	onDone,
}: PromptProps) {
	const { exit } = useApp();
	const p = s.paint;
	// The field lives in a ref as well as in the state: keys that arrive together (a paste, fast typing) are
	// handled before React renders again, so each one must see what the one before it left.
	const field = useRef({ text: "", cursor: 0 });
	const [{ text, cursor }, setField] = useState(field.current);
	const [error, setError] = useState<string | undefined>();
	const [answer, setAnswer] = useState<{ answer?: PromptAnswer } | undefined>();
	const done = useRef(false);

	const update = (text: string, cursor: number) => {
		field.current = { text, cursor };
		setField(field.current);
		setError(undefined);
	};

	useInput((input, key) => {
		if (done.current) return;
		const { text, cursor } = field.current;
		if (key.escape || (key.ctrl && input === "c")) {
			done.current = true;
			return setAnswer({});
		}
		if (key.return) {
			if (text.trim() === "") {
				if (allowEmpty) {
					done.current = true;
					setAnswer({ answer: { value: undefined, empty: true } });
				}
				return;
			}
			let value: unknown = text;
			try {
				if (!plainText) value = JSON.parse(text);
			} catch (e) {
				return setError((e as Error).message);
			}
			const refused = check?.(value);
			if (refused) return setError(refused);
			done.current = true;
			return setAnswer({ answer: { value } });
		}
		if (key.leftArrow) return update(text, Math.max(0, cursor - 1));
		if (key.rightArrow) return update(text, Math.min(text.length, cursor + 1));
		if (key.backspace || key.delete) {
			// Several deletes can arrive as one chunk: each DEL in it removes one character.
			const times = Math.max(
				1,
				[...input].filter((ch) => ch === "\x7f" || ch === "\b").length,
			);
			const from = Math.max(0, cursor - times);
			return update(text.slice(0, from) + text.slice(cursor), from);
		}
		if (input && !key.ctrl && !key.meta) {
			// A chunk can mix text and deletes (fast typing): apply them in order.
			let t = text;
			let c = cursor;
			for (const ch of input) {
				if (ch === "\x7f" || ch === "\b") {
					if (c > 0) {
						t = t.slice(0, c - 1) + t.slice(c);
						c--;
					}
				} else if (ch >= " " || ch === "\t") {
					t = t.slice(0, c) + ch + t.slice(c);
					c++;
				}
			}
			update(t, c);
		}
	});

	useEffect(() => {
		if (!answer) return;
		onDone(answer.answer);
		const id = setTimeout(() => exit(), 0);
		return () => clearTimeout(id);
	}, [answer, onDone, exit]);

	if (answer)
		return (
			<Text>
				{answer.answer
					? `${p.tone("ok", "✔")} ${p.bold(title)} ${p.tone("accent", text)}`
					: `${p.tone("muted", "✗")} ${p.dim(title)}`}
			</Text>
		);

	const before = text.slice(0, cursor);
	const at = text[cursor] ?? " ";
	const after = text.slice(cursor + 1);
	return (
		<Box flexDirection="column">
			<Text>{`${p.tone("accent", "?")} ${p.bold(title)}`}</Text>
			{detail.map((line) => (
				<Text key={line}>{`  ${p.dim(line)}`}</Text>
			))}
			<Text>
				{`${p.gradient("❯")} ${s.highlight(before)}`}
				<Text inverse>{at}</Text>
				{s.highlight(after)}
			</Text>
			{error ? <Text>{`  ${p.tone("error", `✗ ${error}`)}`}</Text> : null}
			<Text dimColor>{s.m.keysPrompt}</Text>
		</Box>
	);
}
