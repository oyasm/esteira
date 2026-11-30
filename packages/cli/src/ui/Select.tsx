/**
 * A picker: arrows move, typing filters, enter chooses, esc cancels. Once chosen it leaves one line with the
 * question and the answer. Layer: cli
 */
import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useState } from "react";
import type { Session } from "../session";
import type { Choice } from "./contract";

export interface SelectProps {
	readonly s: Session;
	readonly title: string;
	readonly choices: readonly Choice[];
	readonly onDone: (value: string | undefined) => void;
}

const WINDOW = 10;

export function Select({ s, title, choices, onDone }: SelectProps) {
	const { exit } = useApp();
	const p = s.paint;
	const [filter, setFilter] = useState("");
	const [cursor, setCursor] = useState(0);
	const [answer, setAnswer] = useState<{ value?: string } | undefined>();
	const shown = choices.filter((c) =>
		`${c.label} ${c.hint ?? ""}`.toLowerCase().includes(filter.toLowerCase()),
	);
	const at = Math.min(cursor, Math.max(0, shown.length - 1));

	useInput((input, key) => {
		if (answer) return;
		if (key.escape || (key.ctrl && input === "c")) setAnswer({});
		else if (key.return) {
			const chosen = shown[at];
			if (chosen) setAnswer({ value: chosen.value });
		} else if (key.upArrow)
			setCursor((c) => (c <= 0 ? Math.max(0, shown.length - 1) : c - 1));
		else if (key.downArrow || key.tab)
			setCursor((c) => (c >= shown.length - 1 ? 0 : c + 1));
		else if (key.backspace || key.delete) {
			setFilter((f) => f.slice(0, -1));
			setCursor(0);
		} else if (input && !key.ctrl && !key.meta) {
			setFilter((f) => f + input);
			setCursor(0);
		}
	});

	useEffect(() => {
		if (!answer) return;
		onDone(answer.value);
		const id = setTimeout(() => exit(), 0);
		return () => clearTimeout(id);
	}, [answer, onDone, exit]);

	if (answer) {
		const label = choices.find((c) => c.value === answer.value)?.label;
		return (
			<Text>
				{answer.value === undefined
					? `${p.tone("muted", "✗")} ${p.dim(title)}`
					: `${p.tone("ok", "✔")} ${p.bold(title)} ${p.tone("accent", label ?? "")}`}
			</Text>
		);
	}

	const first = Math.max(
		0,
		Math.min(at - Math.floor(WINDOW / 2), shown.length - WINDOW),
	);
	const visible = shown.slice(first, first + WINDOW);
	return (
		<Box flexDirection="column">
			<Text>
				{`${p.tone("accent", "?")} ${p.bold(title)} ${filter ? p.tone("info", filter) : p.dim(s.m.filter)}`}
			</Text>
			{visible.map((c, i) => {
				const active = first + i === at;
				const pointer = active ? p.gradient("❯") : " ";
				const label = active ? p.bold(p.tone("accent", c.label)) : c.label;
				return (
					<Text
						key={c.value}
					>{`${pointer} ${label}${c.hint ? `  ${p.dim(c.hint)}` : ""}`}</Text>
				);
			})}
			{shown.length > WINDOW ? (
				<Text dimColor>{`  … ${shown.length - WINDOW}`}</Text>
			) : null}
			{shown.length === 0 ? <Text dimColor>{"  ∅"}</Text> : null}
			<Text dimColor>{s.m.keysSelect}</Text>
		</Box>
	);
}
