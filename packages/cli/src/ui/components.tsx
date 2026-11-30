/**
 * The small pieces of the screens: one ticker that drives every spinner, a spinner, a progress bar and the
 * live tree (core's renderTree, painted, with a spinner on running nodes and a bar on maps). Layer: cli
 */
import {
	type Description,
	type RunView,
	renderTree,
} from "@esteira/core/observe";
import { Text } from "ink";
import { useEffect, useState } from "react";
import type { Session } from "../session";
import { BRAND, hex, mix, type Paint } from "./theme";
import { paintLine, tokenize } from "./tree-tokens";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** A frame counter that ticks every `ms` while mounted. */
export function useTicker(ms = 80): number {
	const [tick, setTick] = useState(0);
	useEffect(() => {
		const id = setInterval(() => setTick((t) => t + 1), ms);
		return () => clearInterval(id);
	}, [ms]);
	return tick;
}

/** The spinner frame of a tick. */
export const spinnerFrame = (tick: number): string =>
	FRAMES[tick % FRAMES.length] as string;

/** A bar of `width` cells, filled in the brand gradient. */
export function bar(
	paint: Paint,
	done: number,
	total: number,
	width = 14,
): string {
	const filled = total > 0 ? Math.round((done / total) * width) : 0;
	let out = "";
	for (let i = 0; i < width; i++)
		out +=
			i < filled
				? paint.rgb(mix(BRAND, i / Math.max(1, width - 1)), "█")
				: paint.dim("░");
	return out;
}

/** The tree of a pipe with the state of its run: spinners on running nodes, bars on maps. */
export function treeLines(
	s: Session,
	description: Description,
	view: RunView | undefined,
	tick: number,
): string[] {
	const text = renderTree(description, view);
	return text.split("\n").map((raw, i) => {
		const line = tokenize(raw);
		const running = line.state?.status === "running";
		const painted = paintLine(
			s.paint,
			s.m,
			line,
			i === 0,
			running ? spinnerFrame(tick) : undefined,
		);
		const items = line.state?.items;
		return items
			? `${painted} ${bar(s.paint, items.done, items.total)}`
			: painted;
	});
}

/** A spinner in the brand's colors. */
export function Spinner({ tick }: { tick: number }) {
	const color = hex(mix(BRAND, (tick % 20) / 19));
	return <Text color={color}>{spinnerFrame(tick)}</Text>;
}
