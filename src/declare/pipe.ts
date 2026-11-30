/**
 * pipe(), pipe.sync() and the pipe object. A pipe is declared by a variadic call with one argument per
 * stage: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). The overloads stop at 12 stages; the
 * implementation accepts any number (pipes built from JSON have no limit). Declaring compiles and validates
 * the whole tree at once, so a malformed pipe throws EsteiraError "declaration" where it is declared.
 * Layer: declare.
 */
import type { CompiledPipe } from "../domain/node";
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
import {
	DEF,
	isPlainObject,
	type PipeDef,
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

// biome-ignore lint/suspicious/noExplicitAny: the use cases run pipes of any type
type Options = RunOptions<any>;

/**
 * @internal The use cases behind the methods of a pipe, handed in once by the composition root (src/compose.ts) with
 * configurePipes(). The declare layer knows them only by shape: the hooks of a run are opaque to it and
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
	toJSON(pipe: CompiledPipe): PipeSpec;
	fromJSON(spec: unknown, registry: Registry): UntypedPipe;
}

let useCases: PipeUseCases | undefined;

/** @internal Wires the pipes to their use cases. Called once, explicitly, by the composition root; a later call replaces. */
export function configurePipes(cases: PipeUseCases): void {
	useCases = cases;
}

function configured(): PipeUseCases {
	if (useCases === undefined) {
		throw new Error(
			'esteira: pipes are not configured: import from "esteira" (or call configurePipes from the composition root)',
		);
	}
	return useCases;
}

const proto = {
	run(this: object, input: unknown, options: Options = {}): unknown {
		const c = compiledOf(this as UntypedPipe);
		const use = configured();
		const internal = use.prepare(c, options);
		if (c.mode === "sync") return use.executeSync(c, input, options, internal);
		return use.execute(c, input, options, internal);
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
		const use = configured();
		const internal = use.prepare(c, options, { startAt: { path, state } });
		if (c.mode === "sync")
			return use.executeSync(c, state.input, options, internal);
		return use.execute(c, state.input, options, internal);
	},
	resume(this: object, snapshot: unknown, options: Options = {}): unknown {
		return configured().resume(
			compiledOf(this as UntypedPipe),
			snapshot,
			options,
		);
	},
	describe(this: object) {
		return compiledOf(this as UntypedPipe).describe();
	},
	toJSON(this: object) {
		return configured().toJSON(compiledOf(this as UntypedPipe));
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
		throw declarationError(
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
			throw declarationError(
				"stage-keys",
				`a parallel stage accepts only parallel and concurrency (found ${extra.join(", ")})`,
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
		const { concurrency } = stage;
		if (concurrency !== undefined) {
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
		throw declarationError(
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
		throw declarationError(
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
		throw declarationError(
			"invalid-pipe-name",
			"a pipe name must be a non-empty string",
		);
	}
	return (...stages: unknown[]) => createPipe(name, mode, stages);
}

/**
 * Declares a pipe of named steps: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). Each stage is a
 * record with one key (the step name, also its key in the state) or { parallel: {...}, concurrency }.
 * A node is a function `(state, ctx) => output`, a pipe, { pipe, from }, { run, ...policy },
 * { when, run, ...policy } or { strategy, cases, otherwise }. pipe.sync declares a pipe whose run returns
 * the output directly; pipe.fromJSON builds one from a JSON spec.
 * @throws EsteiraError "declaration" (details.code says why) when the declaration cannot run: a repeated
 * or reserved name, a malformed node or option, an async node in a sync pipe.
 * @example
 * const checkout = pipe<{ userId: string }, Receipt>("checkout")(
 *   { user: (s) => findUser(s.input.userId) },
 *   { parallel: { profile: (s) => loadProfile(s.user), orders: (s) => loadOrders(s.user) } },
 *   { payment: { strategy: (s) => s.orders.method, cases: { pix: payPix, card: { run: payCard, retry: { times: 2 } } } } },
 *   { receipt: { when: (s) => s.payment.ok, run: (s) => issueReceipt(s.payment) } },
 * );
 * const receipt = await checkout.run({ userId: "u1" });
 */
export const pipe: PipeFactory = Object.assign(
	(name: string) => declarator(name, "async"),
	{
		sync: (name: string) => declarator(name, "sync"),
		fromJSON: (spec: unknown, registry: unknown) =>
			configured().fromJSON(spec, registry as Registry),
	},
) as unknown as PipeFactory;
