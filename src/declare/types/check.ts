/**
 * Validation of a stage, intersected into each parameter of the declarator: `unknown` when the stage is
 * valid, an object type carrying a readable "esteira: ..." message when it is not (repeated or missing keys,
 * missing strategy cases, a codec that does not match, a mount whose entry does not fit, the final Output).
 * Holds rule A2 (`Check` is two distributive conditionals, each with one non-trivial branch); see the
 * header of src/types.ts and docs/plans/prova-tipos before changing it. Layer: declare (types only).
 */
import type { Codec, pipeTypes } from "./core";
import type { OutOf } from "./stage";

type CodecErr<O> = { "esteira: the codec does not match the step output": O };
type CodecCheck<V, O> = (V extends { encode: (v: infer A) => infer W }
	? [O] extends [A]
		? V extends { decode: (x: never) => infer D }
			? [D] extends [O]
				? unknown
				: { decode: (data: W) => O }
			: { decode: (data: W) => O }
		: { encode: (value: O) => unknown }
	: unknown) &
	(V extends { codec: Codec<infer A, unknown> }
		? [O] extends [A]
			? [A] extends [O]
				? unknown
				: { codec: CodecErr<O> }
			: { codec: CodecErr<O> }
		: unknown);
type IsUnion<T, U = T> = T extends unknown
	? [U] extends [T]
		? false
		: true
	: never;
type CheckNode<V, S> = V extends {
	strategy: (...a: never[]) => infer K;
	cases: infer C;
}
	? (string extends K
			? V extends { otherwise: unknown }
				? unknown
				: { "esteira: a strategy over string needs otherwise": never }
			: [Exclude<K, keyof C>] extends [never]
				? unknown
				: {
						cases: {
							[X in Exclude<K, keyof C> & string]: "esteira: missing case";
						};
					}) & {
			cases: { [X in keyof C]: CheckNode<C[X], S> };
		}
	: V extends { when: unknown; then: infer T }
		? V extends { run: unknown }
			? { "esteira: a when node has run or then, not both": never }
			: { then: CheckNode<T, S> }
		: V extends { run: infer T }
			? { run: CheckNode<T, S> } & CodecCheck<V, OutOf<T>>
			: V extends {
						pipe: { readonly [pipeTypes]: { entry: infer E } };
						from: (...a: never[]) => infer X;
					}
				? [X] extends [E]
					? unknown
					: { from: (state: S) => E }
				: V extends { pipe: { readonly [pipeTypes]: { entry: infer E } } }
					? [S] extends [E]
						? unknown
						: { from: (state: S) => E }
					: unknown;
type Many = {
	"esteira: a stage needs exactly one key; use { parallel: {...} } for several": never;
};
type Empty = { "esteira: a stage needs exactly one key": never };
type OutErr<O> = {
	"esteira: the last stage does not return the declared Output": O;
};
type OutOk<X, O> = unknown extends O
	? unknown
	: [X] extends [O]
		? unknown
		: OutErr<O>;
type ParCheck<R, S, O> = R extends { parallel: infer B }
	? {
			parallel: { [J in keyof B]: CheckNode<B[J], S> } & OutOk<
				{ [J in keyof B]: OutOf<B[J]> },
				O
			>;
		}
	: never;
type KeyedCheck<R, S, O> = ([keyof R] extends [never]
	? Empty
	: true extends IsUnion<keyof R>
		? Many
		: unknown) & {
	[K in keyof R]: CheckNode<R[K], S> & OutOk<OutOf<R[K]>, O>;
};
// Rule A2: two distributive conditionals on R, each with one non-trivial branch and the other `unknown`.
type ParPart<R, S, O> = R extends { parallel: unknown }
	? ParCheck<R, S, O>
	: unknown;
type KeyedPart<R, S, O> = R extends { parallel: unknown }
	? unknown
	: KeyedCheck<R, S, O>;
/** @internal Validation of a stage; O is the declared Output on the last stage, unknown elsewhere. */
export type Check<R, S, O> = ParPart<R, S, O> & KeyedPart<R, S, O>;
