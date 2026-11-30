import { isPlainObject, setRef } from "../declare/nodes";
import { pipe } from "../declare/pipe";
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
import { invalidSpec } from "./errors";
import { compileTemplate, pathResolver, type State } from "./paths";
import { writtenWithThen } from "./serialize";
import { NO_CTX, tagged } from "./tags";
import { validateSpec } from "./validate";
import { whenTargetKey } from "./validate-shared";

type Declare = (name: string) => (...stages: unknown[]) => UntypedPipe;

class Builder {
	constructor(readonly registry: Registry) {}

	pipe(spec: PipeSpec | InlinePipeSpec, mode: Mode): UntypedPipe {
		const declare = (mode === "sync" ? pipe.sync : pipe) as unknown as Declare;
		return declare(spec.name)(
			...spec.stages.map((stage) => this.stage(stage, mode)),
		);
	}

	stage(stage: StageSpec, mode: Mode): unknown {
		if (Object.hasOwn(stage, "parallel")) {
			const { parallel, concurrency } = stage as {
				parallel: Record<string, NodeSpec>;
				concurrency?: number;
			};
			return {
				parallel: Object.fromEntries(
					Object.entries(parallel).map(([name, node]) => [
						name,
						this.node(node, name, mode),
					]),
				),
				...(concurrency !== undefined ? { concurrency } : {}),
			};
		}
		const [name, node] = Object.entries(stage)[0] as [string, NodeSpec];
		return Object.fromEntries([[name, this.node(node, name, mode)]]);
	}

	node(spec: NodeSpec, path: string, mode: Mode): unknown {
		const s = spec as Record<string, unknown>;
		const registry = this.registry;
		if (typeof s.use === "string") {
			const name = s.use;
			const fn = (
				registry.functions as Record<
					string,
					(v: unknown, c: unknown) => unknown
				>
			)[name] as (value: unknown, ctx: unknown) => unknown;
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
		if (Object.hasOwn(s, "value")) {
			const resolve = compileTemplate(s.value as Template);
			const step = tagged((state: State, ctx = NO_CTX) => resolve(state, ctx), {
				kind: "value",
				value: s.value as Template,
			});
			return this.policy(step, s);
		}
		if (Object.hasOwn(s, "pipe")) {
			const ref = s.pipe as string | InlinePipeSpec;
			const target =
				typeof ref === "string"
					? (registry.pipes as Record<string, UntypedPipe>)[ref]
					: this.pipe(ref, ref.mode ?? mode);
			const hasFrom = Object.hasOwn(s, "from");
			const from = hasFrom ? compileTemplate(s.from as Template) : undefined;
			const select = tagged(
				from
					? (state: State, ctx = NO_CTX) => from(state, ctx)
					: (state: State) => state,
				hasFrom
					? { kind: "select", pipe: ref, from: s.from as Template }
					: { kind: "select", pipe: ref },
			);
			const mount = this.policy({ pipe: target, from: select }, s) as object;
			return typeof ref === "string" ? setRef(mount, ref) : mount;
		}
		if (typeof s.strategy === "string") {
			const text = s.strategy as SpecPath;
			const resolve = pathResolver(text);
			const selector = tagged(
				(state: State, ctx = NO_CTX) => {
					const value = resolve(state, ctx);
					const type = typeof value;
					if (
						value !== null &&
						(type === "object" ||
							type === "function" ||
							type === "symbol" ||
							type === "bigint")
					) {
						throw new TypeError(
							`esteira: the selector "${text}" of "${path}" resolved to ${type === "object" ? "an object" : `a ${type}`}; it must resolve to a string, number, boolean, null or undefined`,
						);
					}
					return String(value);
				},
				{ kind: "selector", path: text },
			);
			const cases = s.cases as Record<string, NodeSpec>;
			return {
				strategy: selector,
				cases: Object.fromEntries(
					Object.entries(cases).map(([name, node]) => [
						name,
						this.node(node, `${path}:${name}`, mode),
					]),
				),
				...(Object.hasOwn(s, "otherwise")
					? {
							otherwise: this.node(
								s.otherwise as NodeSpec,
								`${path}:otherwise`,
								mode,
							),
						}
					: {}),
			};
		}
		const text = s.when as SpecPath;
		const resolve = pathResolver(text);
		const predicate = tagged(
			(state: State, ctx = NO_CTX) => Boolean(resolve(state, ctx)),
			{
				kind: "predicate",
				path: text,
			},
		);
		// A spec written with the deprecated "then" is serialized back with "then", so it round-trips.
		const legacy = whenTargetKey(s) === "then";
		if (legacy) writtenWithThen.add(predicate);
		const target = this.node((legacy ? s.then : s.run) as NodeSpec, path, mode);
		// The target is passed whole as run (never spread), so a registry ref set on it is kept.
		return { when: predicate, run: target };
	}

	/** Wraps target in { run, ...policy } when the spec node has policy keys. */
	policy(target: unknown, s: Record<string, unknown>): unknown {
		const registry = this.registry;
		const policy: Record<string, unknown> = {};
		const retry = s.retry as
			| { times: number; delay?: number; when?: string }
			| undefined;
		if (retry) {
			const name = retry.when;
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
			policy.retry = {
				times: retry.times,
				...(retry.delay !== undefined ? { delay: retry.delay } : {}),
				...(when ? { when } : {}),
			};
		}
		if (s.timeout !== undefined) policy.timeout = s.timeout;
		if (s.capture === false) policy.capture = false;
		if (typeof s.codec === "string") {
			const name = s.codec;
			const codec = (
				registry.codecs as Record<
					string,
					{ encode(v: unknown): unknown; decode(v: unknown): unknown }
				>
			)[name] as {
				encode(v: unknown): unknown;
				decode(v: unknown): unknown;
			};
			policy.encode = tagged((value: unknown) => codec.encode(value), {
				kind: "codec",
				name,
			});
			policy.decode = tagged((data: unknown) => codec.decode(data), {
				kind: "codec",
				name,
			});
		}
		if (s.snapshot === false) policy.snapshot = false;
		return Object.keys(policy).length > 0 ? { run: target, ...policy } : target;
	}
}

/** runtime.fromJSON: validates spec against registry (throws EsteiraError "invalid-spec") and builds the pipe. */
export function fromJSON(spec: unknown, registry: Registry): UntypedPipe {
	const issues = validateSpec(spec, registry);
	if (issues.length > 0) {
		const name =
			isPlainObject(spec) && typeof spec.name === "string" ? spec.name : "?";
		throw invalidSpec(issues, name);
	}
	const s = spec as PipeSpec;
	return new Builder(registry ?? {}).pipe(s, s.mode ?? "async");
}
