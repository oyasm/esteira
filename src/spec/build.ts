/**
 * Builds a pipe from a validated JSON spec: each spec node becomes the declaration node it stands for, with
 * functions resolved by name in the registry and tagged so toJSON can write them back. The pipe itself is
 * declared by the DeclarePipe the caller hands in (the composition root's), so its methods run with the same
 * use cases as every other pipe.
 * Layer: spec.
 */
import { isPlainObject, setRef } from "../declare/nodes";
import type { DeclarePipe } from "../declare/pipe";
import type { Expr } from "../domain/expr";
import type {
	Context,
	InlinePipeSpec,
	Mode,
	NodeSpec,
	PipeSpec,
	Registry,
	SpecPath,
	StageSpec,
	Template,
	UntypedPipe,
} from "../types";
import { functionOf, lookup } from "./build-lookup";
import { policyKeys, policyOf, withPolicy } from "./build-policy";
import { listOf, predicateOf, selectorOf } from "./build-sources";
import { sleepOf, waitOf } from "./build-wait";
import { invalidSpec } from "./errors";
import { compileTemplate, type State } from "./paths";
import { NO_CTX, namedSchema, tagged } from "./tags";
import { validateSpec } from "./validate";
import { SPEC_SHAPES, type SpecShape } from "./validate-shared";

type Spec = Record<string, unknown>;

/** What a mounted pipe without "from" receives as its entry, by the level the mount sits at. */
type Entry = (state: State) => unknown;

/**
 * Where a node is built: the mode of its pipe and the default entry of a mounted pipe. At a stage the
 * entry is the state; at the level of a map item the item is the entry (as a pipe given directly is in
 * TypeScript).
 */
interface Level {
	readonly mode: Mode;
	readonly entry: Entry;
}

const STATE_ENTRY: Entry = (state) => state;
const ITEM_ENTRY: Entry = (state) => state.input;
const stageLevel = (mode: Mode): Level => ({ mode, entry: STATE_ENTRY });
const itemLevel = (level: Level): Level => ({ ...level, entry: ITEM_ENTRY });

class Builder {
	constructor(
		readonly registry: Registry,
		readonly declare: DeclarePipe,
	) {}

	pipe(
		spec: PipeSpec | InlinePipeSpec,
		mode: Mode,
		root?: Pick<PipeSpec, "version" | "input" | "output">,
	): UntypedPipe {
		const level = stageLevel(mode);
		return this.declare(
			spec.name,
			mode,
			spec.stages.map((stage) => this.stage(stage, level)),
			root ? this.rootOptions(root) : {},
		);
	}

	/** The version and the schemas of the root spec, as pipe(name, options) takes them. */
	rootOptions(root: Pick<PipeSpec, "version" | "input" | "output">) {
		const schema = (name: string | undefined) => {
			const found =
				name === undefined ? undefined : this.registry.schemas?.[name];
			return found && name !== undefined ? namedSchema(found, name) : undefined;
		};
		const input = schema(root.input);
		const output = schema(root.output);
		return {
			...(root.version !== undefined ? { version: root.version } : {}),
			...(input ? { input } : {}),
			...(output ? { output } : {}),
		};
	}

	stage(stage: StageSpec, level: Level): unknown {
		if (Object.hasOwn(stage, "parallel")) {
			const { parallel, concurrency, settle, needs } = stage as {
				parallel: Record<string, NodeSpec>;
				concurrency?: number;
				settle?: true;
				needs?: Record<string, string[]>;
			};
			return {
				parallel: this.nodes(parallel, "", level),
				...(concurrency !== undefined ? { concurrency } : {}),
				...(settle === true ? { settle } : {}),
				...(needs !== undefined ? { needs } : {}),
			};
		}
		const [name, node] = Object.entries(stage)[0] as [string, NodeSpec];
		return Object.fromEntries([[name, this.node(node, name, level)]]);
	}

	/** Builds each node of a record; the path of each is prefix + its name. */
	nodes(specs: Record<string, NodeSpec>, prefix: string, level: Level) {
		return Object.fromEntries(
			Object.entries(specs).map(([name, node]) => [
				name,
				this.node(node, `${prefix}${name}`, level),
			]),
		);
	}

	node(spec: NodeSpec, path: string, level: Level): unknown {
		const s = spec as Spec;
		return BUILD[shapeOf(s)](this, s, path, level);
	}

	use(s: Spec): unknown {
		const name = s.use as string;
		const fn = functionOf(this.registry, name);
		const hasFrom = Object.hasOwn(s, "from");
		const from = hasFrom ? compileTemplate(s.from as Template) : undefined;
		const step =
			fn.length >= 2
				? (state: State, ctx: Context<unknown>) =>
						fn(from ? from(state, ctx) : state, ctx)
				: (state: State, ctx = NO_CTX) =>
						fn(from ? from(state, ctx) : state, ctx);
		tagged(
			step,
			hasFrom
				? { kind: "use", name, from: s.from as Template }
				: { kind: "use", name },
		);
		return setRef(this.policy(step, s) as object, name);
	}

	value(s: Spec): unknown {
		const resolve = compileTemplate(s.value as Template);
		const step = tagged((state: State, ctx = NO_CTX) => resolve(state, ctx), {
			kind: "value",
			value: s.value as Template,
		});
		return this.policy(step, s);
	}

	mount(s: Spec, level: Level): unknown {
		const ref = s.pipe as string | InlinePipeSpec;
		const target =
			typeof ref === "string"
				? lookup(this.registry.pipes, ref, "pipe")
				: this.pipe(ref, ref.mode ?? level.mode);
		const hasFrom = Object.hasOwn(s, "from");
		const from = hasFrom ? compileTemplate(s.from as Template) : undefined;
		const select = tagged(
			from ? (state: State, ctx = NO_CTX) => from(state, ctx) : level.entry,
			hasFrom
				? { kind: "select", pipe: ref, from: s.from as Template }
				: { kind: "select", pipe: ref },
		);
		const mount = this.policy({ pipe: target, from: select }, s) as object;
		return typeof ref === "string" ? setRef(mount, ref) : mount;
	}

	strategy(s: Spec, path: string, level: Level): unknown {
		return {
			strategy: selectorOf(s.strategy as SpecPath | Expr, path),
			cases: this.nodes(s.cases as Record<string, NodeSpec>, `${path}:`, level),
			...(Object.hasOwn(s, "otherwise")
				? {
						otherwise: this.node(
							s.otherwise as NodeSpec,
							`${path}:otherwise`,
							level,
						),
					}
				: {}),
		};
	}

	/** { map, run }: the list from a path or an expression, and run built for the level of an item. */
	map(s: Spec, path: string, level: Level): unknown {
		return {
			map: listOf(s.map as SpecPath | Expr),
			run: this.node(s.run as NodeSpec, `${path}/~`, itemLevel(level)),
			...(s.concurrency !== undefined ? { concurrency: s.concurrency } : {}),
			...(s.settle === true ? { settle: true } : {}),
			...policyOf(this.registry, s),
		};
	}

	when(s: Spec, path: string, level: Level): unknown {
		const predicate = predicateOf(s.when as SpecPath | Expr);
		// Policy on the when node is the policy of its target: build the target with it. The built target is
		// passed whole as run (never spread), so a registry ref set on it is kept.
		const target = this.node(
			{ ...(s.run as Spec), ...policyKeys(s) } as NodeSpec,
			path,
			level,
		);
		return { when: predicate, run: target };
	}

	/** Wraps target in { run, ...policy } when the spec node has policy keys. */
	policy(target: unknown, s: Spec): unknown {
		return withPolicy(this.registry, target, s);
	}
}

type BuildFn = (b: Builder, s: Spec, path: string, level: Level) => unknown;

/** The declaration node each spec shape builds; exhaustive over SpecShape, so a new shape must be built. */
const BUILD: { readonly [S in SpecShape]: BuildFn } = {
	use: (b, s) => b.use(s),
	value: (b, s) => b.value(s),
	pipe: (b, s, _path, level) => b.mount(s, level),
	strategy: (b, s, path, level) => b.strategy(s, path, level),
	when: (b, s, path, level) => b.when(s, path, level),
	map: (b, s, path, level) => b.map(s, path, level),
	wait: (b, s) => waitOf(b.registry, s),
	sleep: (_b, s) => sleepOf(s),
};

/** The shape of a validated spec node, which has exactly one shape key (when, as the last branch was before). */
function shapeOf(s: Spec): SpecShape {
	return SPEC_SHAPES.find((key) => Object.hasOwn(s, key)) ?? "when";
}

/**
 * fromJSON: validates spec against registry (throws EsteiraError "invalid-spec") and builds the pipe
 * with declare.
 */
export function fromJSON(
	spec: unknown,
	registry: Registry,
	declare: DeclarePipe,
): UntypedPipe {
	const issues = validateSpec(spec, registry);
	if (issues.length > 0) {
		const name =
			isPlainObject(spec) && typeof spec.name === "string" ? spec.name : "?";
		throw invalidSpec(issues, name);
	}
	const s = spec as PipeSpec;
	return new Builder(registry ?? {}, declare).pipe(s, s.mode ?? "async", s);
}
