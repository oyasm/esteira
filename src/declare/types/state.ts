/**
 * Which steps exist and which state each one sees, by type: step names, the state at a step, the state at
 * the end, and every path of a pipe (nested ones included). Layer: declare (types only).
 */
import type { pipeTypes } from "./core";
import type { Added } from "./declare";

export type StagesOf<Pp> = Pp extends {
	readonly [pipeTypes]: { stages: infer St };
}
	? St
	: never;
type StateFrom<St, Acc> = St extends readonly [infer H, ...infer T]
	? StateFrom<T, Acc & Added<H>>
	: Acc;
export type StageKeys<R> = R extends { parallel: infer B } ? keyof B : keyof R;
/** Union of the step names of the top level of a pipe (parallel branches included). */
export type StepsOf<Pp> =
	StagesOf<Pp> extends infer St extends readonly unknown[]
		? StageKeys<St[number]> & string
		: never;
type AtWalk<St, K, Acc> = St extends readonly [infer H, ...infer T]
	? K extends StageKeys<H>
		? Acc
		: AtWalk<T, K, Acc & Added<H>>
	: never;
/** The state a top-level step receives. */
export type StateAt<Pp, K extends StepsOf<Pp>> = Pp extends {
	readonly [pipeTypes]: { entry: infer E; stages: infer St };
}
	? AtWalk<
			St,
			K,
			{
				/** The entry the run was given. */
				input: E;
			}
		>
	: never;
/** The state after the last stage: input plus every step. */
export type StateOf<Pp> = Pp extends {
	readonly [pipeTypes]: { entry: infer E; stages: infer St };
}
	? StateFrom<
			St,
			{
				/** The entry the run was given. */
				input: E;
			}
		>
	: never;

type Deeper = [unknown, unknown, unknown, unknown];
type NodePaths<
	V,
	Base extends string,
	D extends unknown[],
> = D["length"] extends Deeper["length"]
	? `${Base}${"/" | ":"}${string}`
	: V extends { readonly [pipeTypes]: { stages: infer St } }
		? StagePaths<St, `${Base}/`, [...D, unknown]>
		: V extends (...a: never[]) => unknown
			? never
			: V extends { strategy: unknown; cases: infer C }
				?
						| {
								[X in keyof C & string]:
									| `${Base}:${X}`
									| NodePaths<C[X], `${Base}:${X}`, [...D, unknown]>;
						  }[keyof C & string]
						| (V extends { otherwise: infer W }
								?
										| `${Base}:otherwise`
										| NodePaths<W, `${Base}:otherwise`, [...D, unknown]>
								: never)
				: V extends { when: unknown; then: infer T }
					? NodePaths<T, Base, D>
					: V extends { map: unknown; run: infer T }
						?
								| `${Base}/~`
								| `${Base}/~${number}`
								| NodePaths<T, `${Base}/~`, [...D, unknown]>
								| NodePaths<T, `${Base}/~${number}`, [...D, unknown]>
						: V extends { run: infer T }
							? NodePaths<T, Base, D>
							: V extends { pipe: infer Pp }
								? NodePaths<Pp, Base, D>
								: never;
type KeyPaths<R, Prefix extends string, D extends unknown[]> = {
	[X in keyof R & string]:
		| `${Prefix}${X}`
		| NodePaths<R[X], `${Prefix}${X}`, D>;
}[keyof R & string];
type StagePaths<
	St,
	Prefix extends string,
	D extends unknown[],
> = St extends readonly [infer H, ...infer T]
	?
			| (H extends { parallel: infer B }
					? `${Prefix}(${string})` | KeyPaths<B, Prefix, D>
					: KeyPaths<H, Prefix, D>)
			| StagePaths<T, Prefix, D>
	: never;
/**
 * Union of the paths of a pipe, nested ones included (deeper than 4 levels, a pattern); string when unknown.
 * A map "items" adds its template "items/~" and its items "items/~3", with the paths of its run below both.
 */
export type PathsOf<Pp> =
	StagesOf<Pp> extends infer St extends readonly unknown[]
		? StagePaths<St, "", []>
		: string;
