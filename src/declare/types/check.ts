/**
 * Validation of a stage, intersected into each parameter of the declarator: `unknown` when the stage is
 * valid, an object type carrying a readable "esteira: ..." message when it is not (repeated or missing keys,
 * missing strategy cases, a codec that does not match, a mount whose entry does not fit, the final Output, the needs of a
 * group and the annotated state of a branch with needs).
 * Holds rule A2 (`Check` is two distributive conditionals, each with one non-trivial branch); see the
 * header of src/types.ts and docs/plans/prova-tipos before changing it. Layer: declare (types only).
 */
import type { Codec, Ctx, pipeTypes } from "./core";
import type { ItemState, OutOf, Settled } from "./stage";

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
/**
 * An undo that does not accept the output of its node (the output of T) and its state: what it must accept
 * instead. The output is computed only when the node has an undo.
 */
type UndoCheck<V, T, S> = V extends { undo: infer U }
	? U extends (output: OutOf<T>, state: S, ctx: Ctx<S>) => unknown
		? unknown
		: { undo: (output: OutOf<T>, state: S, ctx: Ctx<S>) => unknown }
	: unknown;
/**
 * A retry.until whose parameter does not accept the output O of its node: what it must accept instead. As with
 * encode, the output cannot be inferred from the same literal, so the parameter is annotated (an unannotated
 * one is `never`, which this refuses).
 */
type UntilCheck<V, O> = V extends { retry: { until: infer U } }
	? U extends (output: O) => unknown
		? unknown
		: { retry: { until: (output: O) => unknown } }
	: unknown;
type IsUnion<T, U = T> = T extends unknown
	? [U] extends [T]
		? false
		: true
	: never;
/** The element type of the list a map gives. */
type ItemOf<L> = Awaited<L> extends readonly (infer I)[] ? I : never;
type ItemErr<I> = {
	"esteira: the pipe does not accept the item of the map": I;
};
/** What a function run for each item must accept: the item state and its ctx (parent: the state around the map). */
type ItemRunFn<I, S> = (
	state: ItemState<S, I>,
	ctx: Ctx<ItemState<S, I>>,
) => unknown;
/** The run of a map against its item I: a pipe whose entry accepts I, { run, ...policy }, or a function. */
type CheckItem<T, I, S> = T extends { readonly [pipeTypes]: { entry: infer E } }
	? [I] extends [E]
		? unknown
		: ItemErr<I>
	: T extends { run: infer X }
		? { run: CheckItem<X, I, S> } & CodecCheck<T, OutOf<X>> &
				UndoCheck<T, X, ItemState<S, I>> &
				UntilCheck<T, OutOf<X>>
		: T extends ItemRunFn<I, S>
			? unknown
			: ItemRunFn<I, S>;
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
	: V extends { when: unknown; then: unknown }
		? { "esteira: a when node has no then, write { when, run }": never }
		: V extends { map: (...a: never[]) => infer L; run: infer T }
			? { run: CheckItem<T, ItemOf<L>, S> }
			: V extends { run: infer T }
				? { run: CheckNode<T, S> } & CodecCheck<V, OutOf<T>> &
						UndoCheck<V, T, S> &
						UntilCheck<V, OutOf<T>>
				: V extends {
							pipe: { readonly [pipeTypes]: { entry: infer E } };
							from: (...a: never[]) => infer X;
						}
					? ([X] extends [E] ? unknown : { from: (state: S) => E }) &
							UndoCheck<V, V["pipe"], S>
					: V extends { pipe: { readonly [pipeTypes]: { entry: infer E } } }
						? ([S] extends [E] ? unknown : { from: (state: S) => E }) &
								UndoCheck<V, V["pipe"], S>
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
/**
 * never for a key the state S already has (a step of an earlier stage or of an earlier call of a chain, or input):
 * the constraint of a stage does not guard the state (see the header of declare.ts). Keys are compared as the
 * strings they are at runtime, so a step written `1` in one stage and `"1"` in another is the same name. While
 * the stage or the state is still provisional (a key that is string, a state that is any: rule A1), it passes.
 */
type Fresh<K, S> = string extends K
	? unknown
	: unknown extends S
		? unknown
		: `${K & (string | number)}` extends `${Extract<keyof S, string | number>}`
			? never
			: unknown;
// ---------- needs ----------

/** The branches the branches X need directly (N: the needs of the group); distributes over X. */
type Up<N, X> = X extends keyof N
	? N[X] extends readonly (infer E)[]
		? E
		: never
	: never;
/** A plus every branch its members need, transitively: stops once no name is added (a cycle stops too). */
type Closure<N, A> = [Up<N, A>] extends [A] ? A : Closure<N, A | Up<N, A>>;
/** The state of a branch with needs: the state before the group plus the outputs of its ancestors A. */
type NeedsState<S, B, A, T> = S & {
	[X in A & keyof B]: [T] extends [true] ? Settled<OutOf<B[X]>> : OutOf<B[X]>;
};
/**
 * A function branch against the state it gets (the constraint lets an annotated one through, see Annotated in
 * stage.ts); the ctx is the one of the group (same parent). Other nodes are checked by CheckNode.
 */
type BranchCheck<V, St, S, Message extends string> = V extends (
	...a: never[]
) => unknown
	? V extends (state: St, ctx: Ctx<S>) => unknown
		? unknown
		: { [K in Message]: St }
	: unknown;
/** needs: each key a branch, each name another branch, and no cycle. */
type NeedsOf<R, B> = R extends { needs: infer N }
	? {
			[K in keyof N]: K extends keyof B
				? [Up<N, K>] extends [Exclude<keyof B, K>]
					? K extends Closure<N, Up<N, K>>
						? { "esteira: needs forms a cycle through this branch": K }
						: unknown
					: readonly Exclude<keyof B & string, K>[]
				: { "esteira: needs names a branch that is not in the group": K };
		}
	: unknown;
/** A branch J (its node V) against its state: with needs, the state before the group plus the outputs of its ancestors. */
type BranchOf<R, B, J, V, S> = R extends { needs: infer N; settle?: infer T }
	? J extends keyof N
		? BranchCheck<
				V,
				NeedsState<S, B, Closure<N, Up<N, J>>, T>,
				S,
				"esteira: the branch does not accept its state, the state before the group plus the outputs of what it needs"
			>
		: BranchCheck<V, S, S, Plain>
	: BranchCheck<V, S, S, Plain>;
type Plain = "esteira: the branch does not accept the state before the group";
// needs is checked through an optional key and each branch inside the mapped type: a conditional at the top of
// ParCheck is evaluated for the provisional stage of every overload (A1) and cost ~3% in every case.
type ParCheck<R, S, O> = R extends { parallel: infer B }
	? {
			parallel: {
				[J in keyof B]: CheckNode<B[J], S> &
					Fresh<J, S> &
					BranchOf<R, B, J, B[J], S>;
			} & OutOk<
				R extends { settle: true }
					? { [J in keyof B]: Settled<OutOf<B[J]>> }
					: { [J in keyof B]: OutOf<B[J]> },
				O
			>;
			needs?: NeedsOf<R, B>;
		}
	: never;
type KeyedCheck<R, S, O> = ([keyof R] extends [never]
	? Empty
	: true extends IsUnion<keyof R>
		? Many
		: unknown) & {
	[K in keyof R]: CheckNode<R[K], S> & OutOk<OutOf<R[K]>, O> & Fresh<K, S>;
};
// Rule A2: two distributive conditionals on R, each with one non-trivial branch and the other `unknown`.
type ParPart<R, S, O> = R extends { parallel: unknown }
	? ParCheck<R, S, O>
	: unknown;
type KeyedPart<R, S, O> = R extends { parallel: unknown }
	? unknown
	: KeyedCheck<R, S, O>;
/** Validation of a stage; O is the declared Output on the last stage, unknown elsewhere. */
export type Check<R, S, O> = ParPart<R, S, O> & KeyedPart<R, S, O>;
