/**
 * pipe(), pipe.sync() and the pipe object. A pipe is declared by a variadic call with one argument per
 * stage: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). The overloads stop at 12 stages; the
 * implementation accepts any number (pipes built from JSON have no limit). Declaring compiles and validates
 * the whole tree at once, so a malformed pipe throws DeclarationError where it is declared.
 * Layer: declare.
 */
import type { CompiledPipe } from "../domain/node";
import { type AnyRunOptions, need, prepare } from "../runtime";
import type { AnyPipe, Mode, PipeFactory, UntypedPipe } from "../types";
import { compilePipe, DeclarationError } from "./compile";
import {
	DEF,
	isPlainObject,
	type PipeDef,
	pipeDefOf,
	type StageDef,
} from "./nodes";

const compiled = new WeakMap<object, CompiledPipe>();

/** @internal The compiled tree of a declared pipe. */
export function compiledOf(pipe: AnyPipe | UntypedPipe): CompiledPipe {
	const found = compiled.get(pipe as object);
	if (!found) throw new TypeError("esteira: not a pipe");
	return found;
}

/** @internal True for a pipe object. */
export function isPipe(value: unknown): value is UntypedPipe {
	return typeof value === "object" && value !== null && compiled.has(value);
}

function topLevel(c: CompiledPipe, path: string): boolean {
	for (const stage of c.root.stages) {
		if (
			stage.kind === "parallel"
				? stage.stages.some((branch) => branch.path === path)
				: stage.path === path
		) {
			return true;
		}
	}
	return false;
}

type Options = AnyRunOptions;

const proto = {
	run(this: object, input: unknown, options: Options = {}): unknown {
		const c = compiledOf(this as UntypedPipe);
		if (c.mode === "sync")
			return need("executeSync", "run()")(
				c,
				input,
				options,
				prepare(c, options),
			);
		return need("execute", "run()")(c, input, options, prepare(c, options));
	},
	runFrom(
		this: object,
		path: string,
		state: Record<string, unknown>,
		options: Options = {},
	): unknown {
		const c = compiledOf(this as UntypedPipe);
		if (typeof path !== "string" || !topLevel(c, path)) {
			throw new RangeError(
				`esteira: "${String(path)}" is not a top-level step of pipe "${c.name}"`,
			);
		}
		if (typeof state !== "object" || state === null)
			throw new TypeError("esteira: runFrom needs the state of the step");
		const internal = prepare(c, options, { startAt: { path, state } });
		if (c.mode === "sync")
			return need("executeSync", "runFrom()")(
				c,
				state.input,
				options,
				internal,
			);
		return need("execute", "runFrom()")(c, state.input, options, internal);
	},
	resume(this: object, snapshot: unknown, options: Options = {}): unknown {
		return need("resume", "resume()")(
			compiledOf(this as UntypedPipe),
			snapshot,
			options,
		);
	},
	describe(this: object) {
		return compiledOf(this as UntypedPipe).describe();
	},
	toJSON(this: object) {
		return need("toJSON", "toJSON()")(compiledOf(this as UntypedPipe));
	},
};
Object.freeze(proto);

function stageOf(
	stage: unknown,
	pipe: string,
	index: number,
	mode: Mode,
): StageDef {
	const where = { pipe, path: `#${index + 1}` };
	if (!isPlainObject(stage)) {
		throw new DeclarationError(
			"stage-keys",
			"a stage is a record with one key, or { parallel: {...} }",
			where,
		);
	}
	const keys = Object.keys(stage);
	if (Object.hasOwn(stage, "parallel")) {
		const extra = keys.filter(
			(key) => key !== "parallel" && key !== "concurrency",
		);
		if (extra.length > 0) {
			throw new DeclarationError(
				"stage-keys",
				`a parallel stage accepts only parallel and concurrency (found ${extra.join(", ")})`,
				where,
			);
		}
		const branches = stage.parallel;
		if (!isPlainObject(branches) || Object.keys(branches).length === 0) {
			throw new DeclarationError(
				"stage-keys",
				"a parallel stage needs at least one branch",
				where,
			);
		}
		const { concurrency } = stage;
		if (concurrency !== undefined) {
			if (mode === "sync") {
				throw new DeclarationError(
					"sync-concurrency",
					"a sync pipe runs branches in order: concurrency is not accepted",
					where,
				);
			}
			if (
				!(
					typeof concurrency === "number" &&
					Number.isInteger(concurrency) &&
					concurrency >= 1
				)
			) {
				throw new DeclarationError(
					"invalid-option",
					"concurrency must be an integer >= 1",
					where,
				);
			}
		}
		return Object.freeze({
			kind: "parallel",
			branches: Object.freeze(
				Object.entries(branches).map((entry) => Object.freeze(entry)),
			),
			...(concurrency !== undefined
				? { concurrency: concurrency as number }
				: {}),
		});
	}
	if (keys.length !== 1) {
		throw new DeclarationError(
			"stage-keys",
			keys.length === 0
				? "a stage needs exactly one key"
				: `a stage needs exactly one key (found ${keys.join(", ")}); use { parallel: {...} } for several`,
			where,
		);
	}
	const name = keys[0] as string;
	return Object.freeze({ kind: "step", name, value: stage[name] });
}

/** @internal Builds a pipe from its name, mode and stages (any number), with the validation of a declaration. */
export function createPipe(
	name: string,
	mode: Mode,
	stages: readonly unknown[],
): UntypedPipe {
	if (typeof name !== "string" || name === "") {
		throw new DeclarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
	const def: PipeDef = Object.freeze({
		kind: "pipe",
		name,
		mode,
		stages: Object.freeze(
			stages.map((stage, index) => stageOf(stage, name, index, mode)),
		),
	});
	const c = compilePipe(def);
	const pipe = Object.create(proto, {
		name: { value: name, enumerable: true },
		mode: { value: mode, enumerable: true },
		[DEF]: { value: def },
	});
	Object.freeze(pipe);
	compiled.set(pipe, c);
	return pipe as UntypedPipe;
}

function declarator(name: string, mode: Mode) {
	if (typeof name !== "string" || name === "") {
		throw new DeclarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
	return (...stages: unknown[]) => createPipe(name, mode, stages);
}

/**
 * Declares a pipe of named steps: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). Each stage is a
 * record with one key (the step name, also its key in the state) or { parallel: {...}, concurrency }.
 */
export const pipe: PipeFactory = Object.assign(
	(name: string) => declarator(name, "async"),
	{
		sync: (name: string) => declarator(name, "sync"),
		fromJSON: (spec: unknown, registry: unknown) =>
			need("fromJSON", "pipe.fromJSON()")(spec, registry as never),
	},
) as unknown as PipeFactory;

export { pipeDefOf };
