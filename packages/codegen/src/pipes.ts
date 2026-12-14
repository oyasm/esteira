/**
 * The declaration of a pipe spec (the root or an inline pipe). Up to 12 stages (what the overloads of pipe()
 * type) it is one pipe call. Above that it is one chain: pipe<Entry>(name)(...the first 12).pipe(...the next 12)...,
 * the last link with what is left (1 to 12 stages). The chained pipe is the pipe of every stage declared in
 * one call, so nodes keep the paths of the spec, the snapshot version is the same, and every stage reads the
 * state as in a flat pipe. A chain infers its Output, so when the spec names an output type the root ends in
 * `satisfies Pipe<Entry, Output>`, which fixes the contract.
 * Layer: packages (codegen).
 */
import type { Generator, Mode } from "./nodes";
import { stageScope } from "./scope";
import { pipeCall, stageCode } from "./stages";

/** Most stages a pipe call (and each link of a chain) is written with (the overloads of pipe()). */
export const MAX_STAGES = 12;

/** A pipe spec to declare: its name, mode, manual version, schema names (the root only) and stages. */
export interface PipeDecl {
	readonly name: string;
	readonly mode: Mode;
	readonly version?: string;
	readonly input?: string;
	readonly output?: string;
	readonly stages: readonly unknown[];
}

/** What declaring needs: the generator, and a const for each inline pipe. */
export interface Declarer extends Generator {
	declare(hint: string, code: string): string;
}

/** The type arguments of a pipe call, as written. */
export interface TypeArgs {
	readonly entry: string;
	readonly output: string;
}

const typesOf = ({ entry, output }: TypeArgs): string => `${entry}, ${output}`;

/** The code of the pipe call of decl, with the given type arguments; a chain when it has more than 12 stages. */
export function pipeCode(
	gen: Declarer,
	decl: PipeDecl,
	types: TypeArgs,
): string {
	const level = { scope: stageScope, mode: decl.mode, item: false };
	const schema = (name: string | undefined) =>
		name === undefined ? undefined : gen.imported("schemas", name);
	const code = decl.stages.map((stage) => stageCode(gen, stage, level));
	if (code.length <= MAX_STAGES)
		return pipeCall({
			...call(decl, schema),
			types: typesOf(types),
			stages: code,
		});
	const links: (typeof code)[] = [];
	for (let at = MAX_STAGES; at < code.length; at += MAX_STAGES)
		links.push(code.slice(at, at + MAX_STAGES));
	const chain = pipeCall({
		...call(decl, schema),
		types: types.entry,
		stages: code.slice(0, MAX_STAGES),
		links,
	});
	return types.output === "unknown"
		? chain
		: `${chain} satisfies Pipe<${typesOf(types)}>`;
}

/** The name, mode and options of the call: the schema names become the locals of their imports. */
function call(
	decl: PipeDecl,
	schema: (name: string | undefined) => string | undefined,
) {
	const input = schema(decl.input);
	const output = schema(decl.output);
	return {
		name: decl.name,
		mode: decl.mode,
		...(decl.version !== undefined ? { version: decl.version } : {}),
		...(input !== undefined ? { input } : {}),
		...(output !== undefined ? { output } : {}),
	};
}
