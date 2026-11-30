/**
 * Reads and rewrites the $paths of a spec: templates, expressions and conditions, in every node of a stage,
 * with the depth of the scope they are read in (a map item or an inline pipe sees the state around it as
 * $parent). Layer: ui-model
 */
import { isStageSpec } from "./guards";
import { isRecord } from "./pointer";
import type { StageSpec } from "./types";

/** Gets the tokens of a path ("$a.b" -> ["a", "b"]) and the scope depth it is read in; undefined keeps it. */
export type PathRewrite = (
	tokens: readonly string[],
	depth: number,
) => readonly string[] | undefined;

const TEMPLATE_KEYS = ["from", "value", "when", "strategy", "map"];

function rewriteText(
	text: string,
	rewrite: PathRewrite,
	depth: number,
): string {
	const tokens = rewrite(text.slice(1).split("."), depth);
	return tokens === undefined ? text : `$${tokens.join(".")}`;
}

function rewriteJson(
	value: unknown,
	rewrite: PathRewrite,
	depth: number,
): unknown {
	if (typeof value === "string")
		return value.startsWith("$") ? rewriteText(value, rewrite, depth) : value;
	if (Array.isArray(value))
		return value.map((item) => rewriteJson(item, rewrite, depth));
	if (!isRecord(value) || Object.hasOwn(value, "$literal")) return value;
	return mapValues(value, (item) => rewriteJson(item, rewrite, depth));
}

function mapValues(
	record: Record<string, unknown>,
	fn: (value: unknown) => unknown,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [key, fn(value)]),
	);
}

function rewriteStageAt(
	stage: unknown,
	rewrite: PathRewrite,
	depth: number,
): unknown {
	if (!isRecord(stage)) return stage;
	const node = (value: unknown) => rewriteNodeAt(value, rewrite, depth);
	if (isRecord(stage.parallel))
		return { ...stage, parallel: mapValues(stage.parallel, node) };
	return mapValues(stage, node);
}

function rewriteNodeAt(
	node: unknown,
	rewrite: PathRewrite,
	depth: number,
): unknown {
	if (!isRecord(node)) return node;
	const out: Record<string, unknown> = { ...node };
	for (const key of TEMPLATE_KEYS)
		if (key in out) out[key] = rewriteJson(out[key], rewrite, depth);
	if (isRecord(out.wait) && "data" in out.wait)
		out.wait = {
			...out.wait,
			data: rewriteJson(out.wait.data, rewrite, depth),
		};
	if (isRecord(out.cases))
		out.cases = mapValues(out.cases, (item) =>
			rewriteNodeAt(item, rewrite, depth),
		);
	for (const key of ["otherwise", "then"])
		if (key in out) out[key] = rewriteNodeAt(out[key], rewrite, depth);
	if ("run" in out)
		out.run = rewriteNodeAt(out.run, rewrite, "map" in out ? depth + 1 : depth);
	if (isRecord(out.pipe))
		out.pipe = rewriteInlinePipe(out.pipe, rewrite, depth + 1);
	return out;
}

function rewriteInlinePipe(
	pipe: Record<string, unknown>,
	rewrite: PathRewrite,
	depth: number,
): Record<string, unknown> {
	if (!Array.isArray(pipe.stages)) return pipe;
	return {
		...pipe,
		stages: pipe.stages.map((stage) => rewriteStageAt(stage, rewrite, depth)),
	};
}

/** A copy of the stage with every path rewritten (the rewrite only changes strings, so the shape stays). */
export function rewriteStage(
	stage: StageSpec,
	rewrite: PathRewrite,
	depth = 0,
): StageSpec {
	const rewritten = rewriteStageAt(stage, rewrite, depth);
	return isStageSpec(rewritten) ? rewritten : stage;
}

/** Every path a stage reads, with the depth of its scope. */
export function readsOf(
	stage: StageSpec,
): { tokens: readonly string[]; depth: number }[] {
	const reads: { tokens: readonly string[]; depth: number }[] = [];
	rewriteStageAt(
		stage,
		(tokens, depth) => {
			reads.push({ tokens, depth });
			return undefined;
		},
		0,
	);
	return reads;
}

/** True when the tokens read a name of the scope `depth` levels out: depth times "parent", then the name. */
export function readsName(
	tokens: readonly string[],
	depth: number,
	name: string,
): boolean {
	return (
		tokens.slice(0, depth).every((token) => token === "parent") &&
		tokens[depth] === name
	);
}
