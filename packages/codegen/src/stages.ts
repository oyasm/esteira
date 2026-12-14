/**
 * Stages and the declaration of a pipe: a stage is one named node or a parallel group, and a pipe is the
 * call pipe<Entry, Output>(name, { version })(...stages), each stage on its own line, continued by .pipe(...)
 * links when it has more than 12.
 * Layer: packages (codegen).
 */
import {
	type Generator,
	isSpec,
	type Level,
	type Mode,
	nodeCode,
} from "./nodes";
import { type Code, type Entry, object, print } from "./print";

/** The names a stage adds to the state: its key, or the keys of its parallel branches. */
export function namesOf(stage: unknown): string[] {
	if (!isSpec(stage)) return [];
	const branches = stage.parallel;
	return Object.hasOwn(stage, "parallel") && isSpec(branches)
		? Object.keys(branches)
		: Object.keys(stage);
}

/** The literal of a stage: { name: node } or { parallel: { ... }, concurrency?, settle?, needs? }. */
export function stageCode(gen: Generator, stage: unknown, level: Level): Code {
	if (!isSpec(stage))
		throw new TypeError("@esteira/codegen: a stage must be an object");
	const branches = stage.parallel;
	if (!Object.hasOwn(stage, "parallel") || !isSpec(branches))
		return object(
			Object.entries(stage).map(([name, node]) => [
				name,
				nodeCode(gen, node, name, level),
			]),
		);
	const needs = isSpec(stage.needs) ? stage.needs : {};
	const entries: Entry[] = [
		[
			"parallel",
			object(
				Object.entries(branches).map(([name, node]) => [
					name,
					nodeCode(
						gen,
						node,
						name,
						needs[name] === undefined ? level : { ...level, annotated: true },
					),
				]),
			),
		],
	];
	if (stage.concurrency !== undefined)
		entries.push(["concurrency", JSON.stringify(stage.concurrency)]);
	if (stage.settle === true) entries.push(["settle", "true"]);
	const needed = Object.entries(needs).filter(
		([, list]) => Array.isArray(list) && list.length > 0,
	);
	if (needed.length > 0)
		entries.push([
			"needs",
			object(needed.map(([name, list]) => [name, JSON.stringify(list)])),
		]);
	return object(entries);
}

/** What a pipe call is written from. */
export interface PipeCall {
	readonly name: string;
	readonly mode: Mode;
	/** The type arguments, as written between < and >. */
	readonly types: string;
	readonly version?: string;
	/** The locals of the input and output schemas, written as identifiers. */
	readonly input?: string;
	readonly output?: string;
	readonly stages: readonly Code[];
	/** The stages of each .pipe(...) that continues the call, in order. */
	readonly links?: readonly (readonly Code[])[];
}

/** pipe<types>(name, { version, input, output })(...stages), or pipe.sync for a sync pipe, then one .pipe(...stages) per link. */
export function pipeCall(call: PipeCall): string {
	const factory = call.mode === "sync" ? "pipe.sync" : "pipe";
	const entries = [
		call.version !== undefined && `version: ${JSON.stringify(call.version)}`,
		call.input !== undefined && `input: ${call.input}`,
		call.output !== undefined && `output: ${call.output}`,
	].filter((entry) => entry !== false);
	const options = entries.length === 0 ? "" : `, { ${entries.join(", ")} }`;
	const list = (codes: readonly Code[]): string =>
		`(\n${codes.map((stage) => `\t${print(stage, 1)},`).join("\n")}\n)`;
	const links = (call.links ?? []).map((stages) => `.pipe${list(stages)}`);
	return `${factory}<${call.types}>(${JSON.stringify(call.name)}${options})${list(call.stages)}${links.join("")}`;
}
