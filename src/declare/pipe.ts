/**
 * pipe(), pipe.sync() and the pipe object. A pipe is declared by a variadic call with one argument per
 * stage: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). The overloads stop at 12 stages; the
 * implementation accepts any number (pipes built from JSON have no limit). Declaring compiles and validates
 * the whole tree at once, so a malformed pipe throws EsteiraError "declaration" where it is declared.
 * There is no module state: createPipeFactory(useCases) builds the factory, and every pipe it declares keeps
 * those use cases next to its compiled tree, so a pipe runs with the use cases of the factory that made it.
 * Layer: declare.
 */
import type { CompiledPipe } from "../domain/node";
import { pinVersion } from "../domain/version";
import type {
	AnyPipe,
	Mode,
	PipeFactory,
	PipeSpec,
	Registry,
	RunOptions,
	UntypedPipe,
} from "../types";
import { compilePipe, declarationError } from "./compile";
import { DEF, isPlainObject, type PipeDef, type StageDef } from "./nodes";
import { ok, outcomeOf } from "./outcome";

// biome-ignore lint/suspicious/noExplicitAny: the use cases run pipes of any type
type Options = RunOptions<any>;

/**
 * @internal Declares an untyped pipe from its name, mode, stages and manual version (if any): what
 * spec/build.ts builds pipes with.
 */
export type DeclarePipe = (
	name: string,
	mode: Mode,
	stages: readonly unknown[],
	version?: string,
) => UntypedPipe;

/**
 * @internal The use cases behind the methods of a pipe, handed to createPipeFactory() by the composition root
 * (src/compose.ts). The declare layer knows them only by shape: the hooks of a run are opaque to it and
 * travel from prepare() to execute() untouched.
 */
export interface PipeUseCases {
	execute(
		pipe: CompiledPipe,
		input: unknown,
		options: Options,
		internal: object,
	): Promise<unknown>;
	executeSync(
		pipe: CompiledPipe,
		input: unknown,
		options: Options,
		internal: object,
	): unknown;
	prepare(pipe: CompiledPipe, options: Options, extra?: object): object;
	resume(pipe: CompiledPipe, snapshot: unknown, options: Options): unknown;
	cancel(pipe: CompiledPipe, snapshot: unknown, options: Options): unknown;
	toJSON(pipe: CompiledPipe): PipeSpec;
	fromJSON(
		spec: unknown,
		registry: Registry,
		declare: DeclarePipe,
	): UntypedPipe;
}

interface Entry {
	readonly compiled: CompiledPipe;
	readonly use: PipeUseCases;
}

const entries = new WeakMap<object, Entry>();

function entryOf(pipe: object): Entry {
	const found = entries.get(pipe);
	if (!found) throw new TypeError("esteira: not a pipe");
	return found;
}

/** @internal The compiled tree of a declared pipe. */
export function compiledOf(pipe: AnyPipe | UntypedPipe): CompiledPipe {
	return entryOf(pipe).compiled;
}

/** @internal True for a pipe object. */
export function isPipe(value: unknown): value is UntypedPipe {
	return typeof value === "object" && value !== null && entries.has(value);
}

const topLevel = (c: CompiledPipe, path: string): boolean =>
	c.root.stages.some((stage) =>
		stage.kind === "parallel"
			? stage.stages.some((branch) => branch.path === path)
			: stage.path === path,
	);

function start(
	entry: Entry,
	input: unknown,
	options: Options,
	internal: object,
) {
	const { compiled: c, use } = entry;
	if (c.mode === "sync") return use.executeSync(c, input, options, internal);
	return use.execute(c, input, options, internal);
}

const proto = {
	run(this: object, input: unknown, options: Options = {}): unknown {
		const entry = entryOf(this);
		return start(
			entry,
			input,
			options,
			entry.use.prepare(entry.compiled, options),
		);
	},
	/** run, with how it ended as a value: never throws nor rejects. */
	start(this: object, input: unknown, options: Options = {}): unknown {
		const entry = entryOf(this);
		const go = () =>
			start(entry, input, options, entry.use.prepare(entry.compiled, options));
		if (entry.compiled.mode === "sync") {
			try {
				return ok(go());
			} catch (error) {
				return outcomeOf(error);
			}
		}
		try {
			return Promise.resolve(go()).then(ok, outcomeOf);
		} catch (error) {
			return Promise.resolve(outcomeOf(error));
		}
	},
	runFrom(
		this: object,
		path: string,
		state: Record<string, unknown>,
		options: Options = {},
	): unknown {
		const entry = entryOf(this);
		const c = entry.compiled;
		if (typeof path !== "string" || !topLevel(c, path)) {
			throw new RangeError(
				`esteira: "${String(path)}" is not a top-level step of pipe "${c.name}"`,
			);
		}
		if (typeof state !== "object" || state === null)
			throw new TypeError("esteira: runFrom needs the state of the step");
		const internal = entry.use.prepare(c, options, {
			startAt: { path, state },
		});
		return start(entry, state.input, options, internal);
	},
	resume(this: object, snapshot: unknown, options: Options = {}): unknown {
		const entry = entryOf(this);
		return entry.use.resume(entry.compiled, snapshot, options);
	},
	/** Compensates the run of a snapshot: the undo of each completed node, last completed first. */
	cancel(this: object, snapshot: unknown, options: Options = {}): unknown {
		const entry = entryOf(this);
		return entry.use.cancel(entry.compiled, snapshot, options);
	},
	describe(this: object) {
		return entryOf(this).compiled.describe();
	},
	toJSON(this: object) {
		const entry = entryOf(this);
		return entry.use.toJSON(entry.compiled);
	},
};
Object.freeze(proto);

interface Where {
	readonly pipe: string;
	readonly path: string;
}

function checkConcurrency(
	concurrency: unknown,
	mode: Mode,
	where: Where,
): void {
	if (concurrency === undefined) return;
	if (mode === "sync") {
		throw declarationError(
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
		throw declarationError(
			"invalid-option",
			"concurrency must be an integer >= 1",
			where,
		);
	}
}

const PARALLEL_KEYS: readonly string[] = ["parallel", "concurrency", "settle"];

function parallelStage(
	stage: Record<string, unknown>,
	mode: Mode,
	where: Where,
): StageDef {
	const extra = Object.keys(stage).filter(
		(key) => !PARALLEL_KEYS.includes(key),
	);
	if (extra.length > 0) {
		throw declarationError(
			"stage-keys",
			`a parallel stage accepts only parallel, concurrency and settle (found ${extra.join(", ")})`,
			where,
		);
	}
	const branches = stage.parallel;
	if (!isPlainObject(branches) || Object.keys(branches).length === 0) {
		throw declarationError(
			"stage-keys",
			"a parallel stage needs at least one branch",
			where,
		);
	}
	const { concurrency, settle } = stage;
	checkConcurrency(concurrency, mode, where);
	if (settle !== undefined && settle !== true)
		throw declarationError("invalid-option", "settle accepts only true", where);
	return Object.freeze({
		kind: "parallel",
		branches: Object.freeze(
			Object.entries(branches).map((entry) => Object.freeze(entry)),
		),
		...(typeof concurrency === "number" ? { concurrency } : {}),
		...(settle === true ? { settle } : {}),
	});
}

function stepStage(stage: Record<string, unknown>, where: Where): StageDef {
	const keys = Object.keys(stage);
	const [name] = keys;
	if (keys.length !== 1 || name === undefined) {
		throw declarationError(
			"stage-keys",
			keys.length === 0
				? "a stage needs exactly one key"
				: `a stage needs exactly one key (found ${keys.join(", ")}); use { parallel: {...} } for several`,
			where,
		);
	}
	return Object.freeze({ kind: "step", name, value: stage[name] });
}

function stageOf(
	stage: unknown,
	pipe: string,
	index: number,
	mode: Mode,
): StageDef {
	const where = { pipe, path: `#${index + 1}` };
	if (!isPlainObject(stage)) {
		throw declarationError(
			"stage-keys",
			"a stage is a record with one key, or { parallel: {...} }",
			where,
		);
	}
	return Object.hasOwn(stage, "parallel")
		? parallelStage(stage, mode, where)
		: stepStage(stage, where);
}

function checkName(name: unknown): void {
	if (typeof name !== "string" || name === "") {
		throw declarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
}

/** The manual version in the options of pipe(name, options), or undefined; anything else is refused. */
function versionOption(options: unknown, pipe: string): string | undefined {
	if (options === undefined) return undefined;
	const bad = (message: string) =>
		declarationError("invalid-option", message, { pipe });
	if (!isPlainObject(options)) throw bad("pipe options must be { version? }");
	const extra = Object.keys(options).filter((key) => key !== "version");
	if (extra.length > 0) throw bad(`unknown pipe option ${extra.join(", ")}`);
	const { version } = options;
	if (version !== undefined && (typeof version !== "string" || version === ""))
		throw bad("version must be a non-empty string");
	return version;
}

/**
 * @internal Builds a pipe from its name, mode and stages (any number), with the validation of a declaration;
 * its methods run with use. A manual version, when given, is kept with the compiled tree and replaces its
 * structural hash in snapshots and in the check of resume.
 */
export function createPipe(
	name: string,
	mode: Mode,
	stages: readonly unknown[],
	use: PipeUseCases,
	version?: string,
): UntypedPipe {
	checkName(name);
	const def: PipeDef = Object.freeze({
		kind: "pipe",
		name,
		mode,
		stages: Object.freeze(
			stages.map((stage, index) => stageOf(stage, name, index, mode)),
		),
	});
	const compiled = compilePipe(def);
	if (version !== undefined) pinVersion(compiled, version);
	const pipe = Object.create(proto, {
		name: { value: name, enumerable: true },
		mode: { value: mode, enumerable: true },
		[DEF]: { value: def },
	});
	Object.freeze(pipe);
	entries.set(pipe, { compiled, use });
	return pipe;
}

/**
 * @internal Builds `pipe` (with pipe.sync and pipe.fromJSON) over the given use cases. The composition root
 * (src/compose.ts) calls it once; tests call it with use cases of their own.
 */
export function createPipeFactory(use: PipeUseCases): PipeFactory {
	const declare: DeclarePipe = (name, mode, stages, version) =>
		createPipe(name, mode, stages, use, version);
	const declarator = (name: string, mode: Mode, options: unknown) => {
		checkName(name);
		const version = versionOption(options, name);
		return (...stages: unknown[]) => declare(name, mode, stages, version);
	};
	const factory = Object.assign(
		(name: string, options?: unknown) => declarator(name, "async", options),
		{
			sync: (name: string, options?: unknown) =>
				declarator(name, "sync", options),
			fromJSON: (spec: unknown, registry: Registry) =>
				use.fromJSON(spec, registry, declare),
		},
	);
	// The overloads of PipeFactory type the stages; the implementation accepts any.
	return factory as unknown as PipeFactory;
}
