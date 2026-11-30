/**
 * The declaration of a pipe spec (the root or an inline pipe). Up to 12 stages (what the overloads of pipe()
 * type) it is one pipe call. Above that it is split into parts, each a pipe of at most 12 stages, mounted in
 * order by the declared pipe:
 *
 * - part 1 is mounted with from: (s, ctx) => ({ input: s.input, "~parent": ctx.parent }), and every other
 *   part with from: (s) => s.<previous part>, so each part gets as entry the state accumulated so far;
 * - a part other than the last ends with a "carry" stage that gives that state plus what the part added,
 *   which is its output and so the entry of the next part;
 * - inside a part a path to a name of the part reads its state, any other root (the entry too) reads its
 *   input, and "$parent" reads the carried "~parent", so every path resolves to the value fromJSON gives;
 * - the last part has no carry: its last stage is the output of the pipe.
 *
 * The nodes of a part run at "partN/<path>" (plus the nodes partN and partN/carry); outputs, statuses and
 * compensation order are those of the spec. The ctx a registered function gets is that of its part
 * (ctx.parent, ctx.path). With 11 stages per carrying part, a pipe has at most 11 * 11 + 12 = 133 stages.
 * Layer: packages (codegen).
 */
import type { Generator, Mode } from "./nodes";
import { arrow, type Entry, object, SPREAD } from "./print";
import { PARENT_KEY, partScope, read, stageScope } from "./scope";
import { namesOf, pipeCall, stageCode } from "./stages";

/** Most stages a pipe call is written with (the overloads of pipe()). */
export const MAX_STAGES = 12;

/** A pipe spec to declare: its name, mode, manual version and stages. */
export interface PipeDecl {
	readonly name: string;
	readonly mode: Mode;
	readonly version?: string;
	readonly stages: readonly unknown[];
}

/** What declaring needs: the generator, and a const for each part of a split pipe. */
export interface Declarer extends Generator {
	declare(hint: string, code: string): string;
}

/** The type arguments of a pipe call, as written. */
export interface TypeArgs {
	readonly entry: string;
	readonly output: string;
}

const typesOf = ({ entry, output }: TypeArgs): string => `${entry}, ${output}`;

/** The code of the pipe call of decl, with the given type arguments. */
export function pipeCode(
	gen: Declarer,
	decl: PipeDecl,
	types: TypeArgs,
): string {
	if (decl.stages.length > MAX_STAGES) return splitCode(gen, decl, types);
	const level = { scope: stageScope, mode: decl.mode, item: false };
	return pipeCall({
		...decl,
		types: typesOf(types),
		stages: decl.stages.map((stage) => stageCode(gen, stage, level)),
	});
}

/** The stages in parts: 11 per part (room for the carry stage), the rest (at most 12) in the last. */
function partsOf(stages: readonly unknown[]): unknown[][] {
	const parts: unknown[][] = [];
	let rest = [...stages];
	while (rest.length > MAX_STAGES) {
		parts.push(rest.slice(0, MAX_STAGES - 1));
		rest = rest.slice(MAX_STAGES - 1);
	}
	parts.push(rest);
	if (parts.length > MAX_STAGES)
		throw new RangeError(
			`@esteira/codegen: a pipe of ${stages.length} stages is over the 133 a split pipe holds`,
		);
	return parts;
}

/** The carry stage: the entry of the part (what earlier parts carried) plus the names of the part. */
function carryStage(own: readonly string[]): Entry {
	let name = "carry";
	while (own.includes(name)) name = `${name}_`;
	const record = object([
		[SPREAD, read("s", ["input"])],
		...own.map((key): Entry => [key, read("s", [key])]),
	]);
	return [name, arrow("(s)", record)];
}

/** One part of a split pipe; output is the type of the last part (the others give the carried state). */
function partCode(
	gen: Declarer,
	decl: PipeDecl,
	stages: unknown[],
	index: number,
	output: string | undefined,
): string {
	const own = stages.flatMap(namesOf);
	const level = {
		scope: partScope(new Set(own)),
		mode: decl.mode,
		item: false,
	};
	const code = stages.map((stage) => stageCode(gen, stage, level));
	if (output === undefined) code.push(object([carryStage(own)]));
	return gen.declare(
		`${decl.name} part ${index + 1}`,
		pipeCall({
			name: `${decl.name}#part${index + 1}`,
			mode: decl.mode,
			types: `unknown, ${output ?? "unknown"}`,
			stages: code,
		}),
	);
}

function splitCode(gen: Declarer, decl: PipeDecl, types: TypeArgs): string {
	const parts = partsOf(decl.stages);
	const refs = parts.map((stages, index) =>
		partCode(
			gen,
			decl,
			stages,
			index,
			index === parts.length - 1 ? types.output : undefined,
		),
	);
	const first = `(s, ctx) => ({ input: ${read("s", ["input"])}, ${JSON.stringify(PARENT_KEY)}: ctx.parent })`;
	const mounts = refs.map((ref, index) => {
		const from =
			index === 0 ? first : arrow("(s)", read("s", [`part${index}`]));
		return object([
			[
				`part${index + 1}`,
				object([
					["pipe", ref],
					["from", from],
				]),
			],
		]);
	});
	return pipeCall({ ...decl, types: typesOf(types), stages: mounts });
}
