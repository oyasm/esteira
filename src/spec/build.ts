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
import { listOf, predicateOf, selectorOf } from "./build-sources";
import { waitOf } from "./build-wait";
import { invalidSpec } from "./errors";
import { compileTemplate, type State } from "./paths";
import { writtenWithThen } from "./serialize";
import { NO_CTX, tagged } from "./tags";
import { validateSpec } from "./validate";
import { SPEC_SHAPES, type SpecShape, whenTargetKey } from "./validate-shared";

type Spec = Record<string, unknown>;
type Fn = (value: unknown, ctx: unknown) => unknown;
type Codec = { encode(v: unknown): unknown; decode(v: unknown): unknown };

class Builder {
	constructor(
		readonly registry: Registry,
		readonly declare: DeclarePipe,
	) {}

	pipe(
		spec: PipeSpec | InlinePipeSpec,
		mode: Mode,
		version?: string,
	): UntypedPipe {
		return this.declare(
			spec.name,
			mode,
			spec.stages.map((stage) => this.stage(stage, mode)),
			version,
		);
	}

	stage(stage: StageSpec, mode: Mode): unknown {
		if (Object.hasOwn(stage, "parallel")) {
			const { parallel, concurrency, settle } = stage as {
				parallel: Record<string, NodeSpec>;
				concurrency?: number;
				settle?: true;
			};
			return {
				parallel: this.nodes(parallel, "", mode),
				...(concurrency !== undefined ? { concurrency } : {}),
				...(settle === true ? { settle } : {}),
			};
		}
		const [name, node] = Object.entries(stage)[0] as [string, NodeSpec];
		return Object.fromEntries([[name, this.node(node, name, mode)]]);
	}

	/** Builds each node of a record; the path of each is prefix + its name. */
	nodes(
		specs: Record<string, NodeSpec>,
		prefix: string,
		mode: Mode,
		item = false,
	) {
		return Object.fromEntries(
			Object.entries(specs).map(([name, node]) => [
				name,
				this.node(node, `${prefix}${name}`, mode, item),
			]),
		);
	}

	/**
	 * Builds one node. item: the node runs in the level of a map item, where a "pipe" without "from" gets the
	 * item as entry (as a pipe given directly does in TypeScript).
	 */
	node(spec: NodeSpec, path: string, mode: Mode, item = false): unknown {
		const s = spec as Spec;
		return BUILD[shapeOf(s)](this, s, path, mode, item);
	}

	use(s: Spec): unknown {
		const name = s.use as string;
		const fn = (this.registry.functions as Record<string, Fn>)[name] as Fn;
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

	mount(s: Spec, mode: Mode, item: boolean): unknown {
		const ref = s.pipe as string | InlinePipeSpec;
		const target =
			typeof ref === "string"
				? (this.registry.pipes as Record<string, UntypedPipe>)[ref]
				: this.pipe(ref, ref.mode ?? mode);
		const hasFrom = Object.hasOwn(s, "from");
		const from = hasFrom ? compileTemplate(s.from as Template) : undefined;
		const select = tagged(
			from
				? (state: State, ctx = NO_CTX) => from(state, ctx)
				: item
					? (state: State) => state.input
					: (state: State) => state,
			hasFrom
				? { kind: "select", pipe: ref, from: s.from as Template }
				: { kind: "select", pipe: ref },
		);
		const mount = this.policy({ pipe: target, from: select }, s) as object;
		return typeof ref === "string" ? setRef(mount, ref) : mount;
	}

	strategy(s: Spec, path: string, mode: Mode, item: boolean): unknown {
		return {
			strategy: selectorOf(s.strategy as SpecPath | Expr, path),
			cases: this.nodes(
				s.cases as Record<string, NodeSpec>,
				`${path}:`,
				mode,
				item,
			),
			...(Object.hasOwn(s, "otherwise")
				? {
						otherwise: this.node(
							s.otherwise as NodeSpec,
							`${path}:otherwise`,
							mode,
							item,
						),
					}
				: {}),
		};
	}

	/** { map, run }: the list from a path or an expression, and run built for the level of an item. */
	map(s: Spec, path: string, mode: Mode): unknown {
		return {
			map: listOf(s.map as SpecPath | Expr),
			run: this.node(s.run as NodeSpec, `${path}/~`, mode, true),
			...(s.concurrency !== undefined ? { concurrency: s.concurrency } : {}),
			...(s.settle === true ? { settle: true } : {}),
			...this.policyOf(s),
		};
	}

	when(s: Spec, path: string, mode: Mode, item: boolean): unknown {
		const predicate = predicateOf(s.when as SpecPath | Expr);
		// A spec written with the deprecated "then" is serialized back with "then", so it round-trips.
		const legacy = whenTargetKey(s) === "then";
		if (legacy) writtenWithThen.add(predicate);
		const policy = policyKeys(s);
		if (legacy || Object.keys(policy).length === 0) {
			// The target is passed whole as run (never spread), so a registry ref set on it is kept.
			const target = this.node(
				(legacy ? s.then : s.run) as NodeSpec,
				path,
				mode,
				item,
			);
			return { when: predicate, run: target };
		}
		// Policy on the when node is the policy of its target: build the target with it, so the registry
		// ref stays on the built target, and mount it as the then target (same compiled node as { when, run, ...policy }).
		const target = this.node(
			{ ...(s.run as Spec), ...policy } as NodeSpec,
			path,
			mode,
			item,
		);
		return { when: predicate, then: target };
	}

	/** The policy keys of a spec node, as a declaration node takes them (retry and codec resolved). */
	policyOf(s: Spec): Spec {
		const policy: Spec = {};
		if (s.retry) policy.retry = this.retry(s.retry as RetrySpec);
		if (s.timeout !== undefined) policy.timeout = s.timeout;
		if (s.capture === false) policy.capture = false;
		if (typeof s.codec === "string") Object.assign(policy, this.codec(s.codec));
		if (s.snapshot === false) policy.snapshot = false;
		if (s.undo !== undefined) policy.undo = this.undo(s.undo as UndoSpec);
		return policy;
	}

	/**
	 * The undo of a node: { use } names a registered function, called with the output of the node and the ctx
	 * (the state is not passed: a registered function takes (value, ctx)).
	 */
	undo(spec: UndoSpec): unknown {
		const name = spec.use;
		const fn = (this.registry.functions as Record<string, Fn>)[name] as Fn;
		return tagged(
			(output: unknown, _state: unknown, ctx = NO_CTX) => fn(output, ctx),
			{ kind: "undo", name },
		);
	}

	/** Wraps target in { run, ...policy } when the spec node has policy keys. */
	policy(target: unknown, s: Spec): unknown {
		const policy = this.policyOf(s);
		return Object.keys(policy).length > 0 ? { run: target, ...policy } : target;
	}

	retry(retry: RetrySpec): Spec {
		const name = retry.when;
		const registry = this.registry;
		const when =
			name === undefined
				? undefined
				: tagged(
						(error: unknown) =>
							(registry.retryWhen as Record<string, (e: unknown) => boolean>)[
								name
							]?.(error) === true,
						{ kind: "retryWhen", name },
					);
		return {
			times: retry.times,
			...(retry.delay !== undefined ? { delay: retry.delay } : {}),
			...(when ? { when } : {}),
		};
	}

	codec(name: string): Spec {
		const codec = (this.registry.codecs as Record<string, Codec>)[
			name
		] as Codec;
		return {
			encode: tagged((value: unknown) => codec.encode(value), {
				kind: "codec",
				name,
			}),
			decode: tagged((data: unknown) => codec.decode(data), {
				kind: "codec",
				name,
			}),
		};
	}
}

type BuildFn = (
	b: Builder,
	s: Spec,
	path: string,
	mode: Mode,
	item: boolean,
) => unknown;

/** The declaration node each spec shape builds; exhaustive over SpecShape, so a new shape must be built. */
const BUILD: { readonly [S in SpecShape]: BuildFn } = {
	use: (b, s) => b.use(s),
	value: (b, s) => b.value(s),
	pipe: (b, s, _path, mode, item) => b.mount(s, mode, item),
	strategy: (b, s, path, mode, item) => b.strategy(s, path, mode, item),
	when: (b, s, path, mode, item) => b.when(s, path, mode, item),
	map: (b, s, path, mode) => b.map(s, path, mode),
	wait: (b, s) => waitOf(b.registry, s),
};

/** The shape of a validated spec node, which has exactly one shape key (when, as the last branch was before). */
function shapeOf(s: Spec): SpecShape {
	return SPEC_SHAPES.find((key) => Object.hasOwn(s, key)) ?? "when";
}

const POLICY_KEYS = [
	"retry",
	"timeout",
	"capture",
	"codec",
	"snapshot",
	"undo",
] as const;

/** The policy keys present on a spec node. */
function policyKeys(s: Spec): Spec {
	const policy: Spec = {};
	for (const key of POLICY_KEYS)
		if (Object.hasOwn(s, key)) policy[key] = s[key];
	return policy;
}

type RetrySpec = { times: number; delay?: number; when?: string };
type UndoSpec = { use: string };

/**
 * pipe.fromJSON: validates spec against registry (throws EsteiraError "invalid-spec") and builds the pipe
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
	return new Builder(registry ?? {}, declare).pipe(
		s,
		s.mode ?? "async",
		s.version,
	);
}
