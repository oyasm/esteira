/**
 * pipe(), pipe.sync() and the pipe object. A pipe is declared by a variadic call with one argument per
 * stage: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). The overloads stop at 12 stages per call and
 * .pipe(...stages) continues with 12 more; the implementation accepts any number (pipes built from JSON have
 * no limit). Declaring compiles and validates
 * the whole tree at once, so a malformed pipe throws EsteiraError "declaration" where it is declared.
 * pipe.pipe(...stages) continues a pipe: it compiles again, with the same name, mode, use cases and options,
 * the frozen stage definitions of the pipe followed by the new ones (not the stage objects the user wrote, which
 * may have changed since), so the result is the pipe declared flat in one call
 * (same version, same spec, interchangeable snapshots), and the pipe it continues is left as it is.
 * There is no module state: createPipeFactory(useCases) builds the factory, and every pipe it declares keeps
 * those use cases next to its compiled tree, so a pipe runs with the use cases of the factory that made it.
 * Layer: declare.
 */
import type { CompiledPipe } from "../domain/node";
import {
	isStandardSchema,
	type StandardSchema,
	setSchemas,
} from "../domain/schema";
import {
	type Migration,
	type Migrations,
	pinVersion,
	setMigrations,
	versionOf,
} from "../domain/version";
import type {
	AnyPipe,
	Mode,
	PipeFactory,
	PipeSpec,
	RunOptions,
	UntypedPipe,
} from "../types";
import { compilePipe, declarationError } from "./compile";
import { DEF, isPlainObject, type PipeDef, type StageDef } from "./nodes";
import { ok, outcomeOf } from "./outcome";
import { stageOf } from "./stages";

// biome-ignore lint/suspicious/noExplicitAny: the use cases run pipes of any type
type Options = RunOptions<any>;

/**
 * @internal The options a pipe is declared with, already validated: its manual version, its migrations and the
 * Standard Schemas of its input and output.
 */
export interface DeclareOptions {
	readonly version?: string;
	readonly migrate?: Migrations;
	readonly input?: StandardSchema;
	readonly output?: StandardSchema;
}

/**
 * @internal Declares an untyped pipe from its name, mode, stages and options: what spec/build.ts builds
 * pipes with.
 */
export type DeclarePipe = (
	name: string,
	mode: Mode,
	stages: readonly unknown[],
	options?: DeclareOptions,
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
	toJSON(pipe: CompiledPipe, options?: unknown): PipeSpec;
}

interface Entry {
	readonly compiled: CompiledPipe;
	readonly use: PipeUseCases;
	/** The frozen definition the pipe was compiled from, whose stages .pipe(...) compiles again before its own. */
	readonly def: PipeDef;
	/** The options the pipe was declared with, which .pipe(...) keeps: its manual version and migrations. */
	readonly opts: DeclareOptions;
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
	toJSON(this: object, options?: unknown) {
		const entry = entryOf(this);
		return entry.use.toJSON(entry.compiled, options);
	},
	/**
	 * A new pipe: this one's stages, then these; same name, mode, use cases, version, migrations and schemas (the
	 * output schema checks the output of the longer pipe: .pipe continues one pipe past 12 stages).
	 */
	pipe(this: object, ...stages: unknown[]): UntypedPipe {
		const { def, use, opts } = entryOf(this);
		if (stages.length === 0)
			throw declarationError(
				"empty-pipe",
				".pipe(...) needs at least one stage",
				{ pipe: def.name },
			);
		const more = stages.map((stage, index) =>
			stageOf(stage, def.name, def.stages.length + index, def.mode),
		);
		return pipeOf(def.name, def.mode, [...def.stages, ...more], use, opts);
	},
};
Object.freeze(proto);

function checkName(name: unknown): void {
	if (typeof name !== "string" || name === "") {
		throw declarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
}
const optionError = (pipe: string, message: string) =>
	declarationError("invalid-option", message, { pipe });

const isMigration = (value: unknown): value is Migration =>
	typeof value === "function";

/** The migrations in options.migrate, as a frozen copy; anything but { [fromVersion]: function } is refused. */
function migrateOption(migrate: unknown, pipe: string): Migrations {
	if (!isPlainObject(migrate))
		throw optionError(
			pipe,
			"migrate must be a plain object { [fromVersion]: (snapshot) => snapshot }",
		);
	const table: Record<string, Migration> = {};
	for (const [from, step] of Object.entries(migrate)) {
		if (from === "")
			throw optionError(pipe, "a key of migrate must be a non-empty version");
		if (!isMigration(step))
			throw optionError(pipe, `migrate["${from}"] must be a function`);
		table[from] = step;
	}
	return Object.freeze(table);
}

/** The options of pipe(name, options), validated; anything else is refused with "invalid-option". */
function pipeOptions(options: unknown, pipe: string): DeclareOptions {
	if (options === undefined) return {};
	if (!isPlainObject(options))
		throw optionError(
			pipe,
			"pipe options must be { version?, migrate?, input?, output? }",
		);
	const extra = Object.keys(options).filter(
		(key) => !OPTION_KEYS.includes(key),
	);
	if (extra.length > 0)
		throw optionError(pipe, `unknown pipe option ${extra.join(", ")}`);
	const { version, migrate, input, output } = options;
	if (version !== undefined && (typeof version !== "string" || version === ""))
		throw optionError(pipe, "version must be a non-empty string");
	const out: {
		version?: string;
		migrate?: Migrations;
		input?: StandardSchema;
		output?: StandardSchema;
	} = {};
	if (version !== undefined) out.version = version;
	if (migrate !== undefined) out.migrate = migrateOption(migrate, pipe);
	if (input !== undefined) out.input = schemaOption(input, "input", pipe);
	if (output !== undefined) out.output = schemaOption(output, "output", pipe);
	return out;
}

const OPTION_KEYS = ["version", "migrate", "input", "output"];

function schemaOption(
	value: unknown,
	key: "input" | "output",
	pipe: string,
): StandardSchema {
	if (!isStandardSchema(value))
		throw optionError(
			pipe,
			`${key} must be a Standard Schema (zod, valibot, arktype, ...): an object with "~standard"`,
		);
	return value;
}

/** Keeps the version and the migrations of options with the compiled tree. */
function applyOptions(compiled: CompiledPipe, options: DeclareOptions): void {
	setSchemas(compiled, {
		...(options.input ? { input: options.input } : {}),
		...(options.output ? { output: options.output } : {}),
	});
	if (options.version !== undefined) pinVersion(compiled, options.version);
	if (options.migrate === undefined) return;
	// Checked here, not in pipeOptions: without a manual version, the version is the hash of the stages.
	const own = versionOf(compiled);
	if (Object.hasOwn(options.migrate, own))
		throw optionError(
			compiled.name,
			`migrate has a migration from "${own}", the version of the pipe itself`,
		);
	setMigrations(compiled, options.migrate);
}

/**
 * @internal Builds a pipe from its name, mode and stages (any number), with the validation of a declaration;
 * its methods run with use. A manual version, when given, is kept with the compiled tree and replaces its
 * structural hash in snapshots and in the check of resume; migrations are kept with it too, for resume.
 * @throws EsteiraError "declaration" ("invalid-option") when migrate has a key equal to the version of the pipe.
 */
export function createPipe(
	name: string,
	mode: Mode,
	stages: readonly unknown[],
	use: PipeUseCases,
	options: DeclareOptions = {},
): UntypedPipe {
	checkName(name);
	return pipeOf(
		name,
		mode,
		stages.map((stage, index) => stageOf(stage, name, index, mode)),
		use,
		options,
	);
}

/** Compiles a pipe from its stage definitions, already validated one by one, and builds the pipe object. */
function pipeOf(
	name: string,
	mode: Mode,
	stages: readonly StageDef[],
	use: PipeUseCases,
	options: DeclareOptions,
): UntypedPipe {
	const def: PipeDef = Object.freeze({
		kind: "pipe",
		name,
		mode,
		stages: Object.freeze([...stages]),
	});
	const compiled = compilePipe(def);
	applyOptions(compiled, options);
	const pipe = Object.create(proto, {
		name: { value: name, enumerable: true },
		mode: { value: mode, enumerable: true },
		[DEF]: { value: def },
	});
	Object.freeze(pipe);
	entries.set(pipe, { compiled, use, def, opts: options });
	return pipe;
}

/**
 * @internal The declaration every pipe of a factory goes through: name, mode, stages and options to a pipe
 * that runs with the given use cases. The composition root also hands it to fromJSON (@esteira/core/spec),
 * so a pipe built from JSON runs with the same use cases as one declared with `pipe`.
 */
export function createDeclare(use: PipeUseCases): DeclarePipe {
	return (name, mode, stages, options) =>
		createPipe(name, mode, stages, use, options);
}

/**
 * @internal Builds `pipe` (with pipe.sync) over the given use cases. The composition root
 * (src/compose.ts) calls it once; tests call it with use cases of their own.
 */
export function createPipeFactory(use: PipeUseCases): PipeFactory {
	const declare = createDeclare(use);
	const declarator = (name: string, mode: Mode, options: unknown) => {
		checkName(name);
		const opts = pipeOptions(options, name);
		return (...stages: unknown[]) => declare(name, mode, stages, opts);
	};
	const factory = Object.assign(
		(name: string, options?: unknown) => declarator(name, "async", options),
		{
			sync: (name: string, options?: unknown) =>
				declarator(name, "sync", options),
		},
	);
	// The overloads of PipeFactory type the stages; the implementation accepts any.
	return factory as unknown as PipeFactory;
}
