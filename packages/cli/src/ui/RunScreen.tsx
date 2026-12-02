/**
 * The live run: the tree redrawn as the run goes (spinners, map progress), the time since it started, and at
 * the end a summary box with the status, the nodes by status and the time. Ctrl+C aborts the run.
 * Layer: cli
 */
import type { Description, RunView } from "@esteira/core/observe";
import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { countStatuses, duration, type Session } from "../session";
import { Spinner, treeLines, useTicker } from "./components";
import { box } from "./theme";
import { toneOf } from "./tree-tokens";

export interface RunScreenProps {
	readonly s: Session;
	readonly description: Description;
	readonly view: () => RunView | undefined;
	/** Settles when the run does. */
	readonly done: Promise<unknown>;
	readonly onInterrupt: () => void;
}

export function summaryBox(
	s: Session,
	view: RunView | undefined,
	interrupted: boolean,
): string[] {
	const p = s.paint;
	if (!view) return [];
	const status = interrupted ? "aborted" : view.status;
	const tone = toneOf(status);
	const counts = Object.entries(countStatuses(view))
		.map(([st, n]) => p.tone(toneOf(st), `${n} ${s.m.status[st] ?? st}`))
		.join(p.dim(" · "));
	const lines = [
		`${p.bold(p.tone(tone, s.m.status[status] ?? status))}${view.duration === undefined ? "" : p.tone("muted", `  ${s.m.took} ${duration(view.duration)}`)}`,
		counts,
		p.dim(`${s.m.runId} ${view.runId}`),
	].filter(Boolean);
	return box(p, lines, { title: `▰ ${view.pipe}`, tone, columns: s.columns });
}

export function RunScreen({
	s,
	description,
	view,
	done,
	onInterrupt,
}: RunScreenProps) {
	const tick = useTicker();
	const { exit } = useApp();
	const [finished, setFinished] = useState(false);
	const interrupted = useRef(false);
	const started = useRef(Date.now());

	useInput((input, key) => {
		if (key.ctrl && input === "c" && !finished) {
			interrupted.current = true;
			onInterrupt();
		}
	});

	useEffect(() => {
		let alive = true;
		done.finally(() => {
			if (alive) setFinished(true);
		});
		return () => {
			alive = false;
		};
	}, [done]);

	useEffect(() => {
		if (finished) {
			const id = setTimeout(() => exit(), 0);
			return () => clearTimeout(id);
		}
	}, [finished, exit]);

	const current = view();
	// Nothing ran (a refused signal): no tree without statuses; the error follows.
	if (finished && !current) return null;
	const lines = treeLines(s, description, current, tick);
	const elapsed = duration(Date.now() - started.current);
	return (
		<Box flexDirection="column">
			<Text>{lines.join("\n")}</Text>
			{finished ? (
				<Box marginTop={1}>
					<Text>{summaryBox(s, current, interrupted.current).join("\n")}</Text>
				</Box>
			) : (
				<Box marginTop={1} gap={1}>
					<Spinner tick={tick} />
					<Text>{s.paint.tone("muted", `${s.m.elapsed} ${elapsed}`)}</Text>
					<Text dimColor>
						{interrupted.current ? s.m.interrupted : "ctrl+c"}
					</Text>
				</Box>
			)}
		</Box>
	);
}
