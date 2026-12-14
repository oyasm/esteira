/**
 * The declarator: `pipe<Entry, Output, Parent>(name)(stage1, ..., stage12)` and `.pipe(stage1, ..., stage12)`,
 * both the same twelve overloads (Chain, over a base state B), the factory that hands them out, and `Added`, the
 * state each stage adds (rule A1: `any` while a stage is still its provisional constraint). The overloads stay
 * together in this one file, above the ~400-line target, because they are one signature written twelve times (a
 * variadic tuple does not infer later stages; see docs/plans/prova-tipos) and must change together. Each
 * overload threads the state with `Added` and validates each parameter with `Check` (rule A2, check.ts); the
 * constraint of a stage guards only malformed keys (Stage<S, M, unknown>), and Check refuses repeated ones: a
 * guard over the generic base B made the declaration of Chain exponential in TS 5.9 (docs/plans/prova-encadeamento).
 * The output is inferred from the last stage when Output is omitted (`Out`). `.pipe` lives in Chainable,
 * intersected with Pipe (`Chained`), and not in Pipe: as a member it entered the variance of Pipe.
 * `Added`, `Out` and the fold of a chain's base are declared here and not in stage.ts on purpose: a generic
 * alias referenced through an import gets its own instantiation cache entry, and the overloads reference `Added`
 * 78 times, which cost about 900 extra instantiations (3%) in tests/type-perf when it was imported.
 * Layer: declare (types only).
 */
import type { Mode } from "../../domain/node";
import type { StandardSchema } from "../../domain/schema";
import type { SnapshotData } from "../../domain/snapshot";
import type { Check } from "./check";
import type { Pipe, WithParent } from "./core";
import type { PipeSpec, Registry } from "./spec";
import type { OutOf, Stage } from "./stage";

// ---------- the state a stage adds (rule A1) ----------

// biome-ignore lint/suspicious/noExplicitAny: rule A1, the provisional state of a stage not yet inferred
type Loose = any;
/**
 * Keys and outputs a stage adds to the state; `any` while the stage is still its constraint (A1). The branches
 * of a group with settle add their outcome (`settle` is inferred as T: unknown when absent).
 */
export type Added<R> = R extends { parallel: infer B; settle?: infer T }
	? string extends keyof B
		? Loose
		: {
				// The outcome is written out instead of Settled<...>: an imported alias here costs instantiations.
				[K in keyof B]: [T] extends [true]
					? { ok: true; value: OutOf<B[K]> } | { ok: false; error: unknown }
					: OutOf<B[K]>;
			}
	: string extends keyof R
		? Loose
		: { [K in keyof R]: OutOf<R[K]> };

// ---------- declarator ----------

/** The state of the first stage. */
export type S0<E, P> = {
	/** The entry the run was given. */
	input: E;
} & WithParent<P>;

/**
 * The output a pipe declares: O when given, otherwise the output of its last stage R (an explicit unknown
 * infers too; an explicit any stays any, hence the test of any first). Mirrors check.ts: a group gives the
 * record of its branch outputs (their outcomes with settle), a keyed stage the output of its only key.
 */
export type Out<O, R> = 0 extends 1 & O
	? O
	: unknown extends O
		? LastOut<R>
		: O;
type LastOut<R> = R extends { parallel: infer B; settle?: infer T }
	? {
			[K in keyof B]: [T] extends [true]
				? { ok: true; value: OutOf<B[K]> } | { ok: false; error: unknown }
				: OutOf<B[K]>;
		}
	: OutOf<R[keyof R]>;
/** The stages of a chained pipe: the earlier ones, then the new ones; unknown stays unknown (an untyped pipe). */
type Join<Pre, R extends readonly unknown[]> = Pre extends readonly unknown[]
	? [...Pre, ...R]
	: unknown;
type Fold<St, Acc> = St extends readonly [infer H, ...infer T]
	? Fold<T, Acc & Added<H>>
	: Acc;
/** The state after the stages St of a pipe: S0 plus what each stage adds; the base of the stages of pipe.pipe(...). */
export type BaseOf<E, P, St> = Fold<St, S0<E, P>>;

/** A pipe that can be continued: what pipe(name)(...stages), .pipe(...stages) and pipe.fromJSON give. */
export type Chained<E, O, P, St, M extends Mode> = Pipe<E, O, P, St, M> &
	Chainable<E, P, St, M>;
/**
 * The .pipe(...) of a pipe. It is intersected with Pipe instead of being a member of it: as a member, its twelve
 * overloads entered the variance of Pipe, and the first assignment to AnyPipe or `satisfies Pipe<E, O>` in a
 * program cost ~45,000 instantiations (docs/plans/prova-encadeamento).
 */
export interface Chainable<E, P, St, M extends Mode> {
	/**
	 * Continues the pipe with 1 to 12 more stages and gives a new pipe; this one is left as it is. The stages see
	 * the state after the last stage of this pipe, and the output of the new pipe is the output of its last stage
	 * (fix it with `satisfies Pipe<Entry, Output>`). The new pipe has the name, mode, version and migrations of
	 * this one, and is the pipe declared with all the stages in one call: same version and JSON, so their
	 * snapshots are interchangeable. A manual `version` and `migrate` are inherited as they are, so with a pinned
	 * version bump it whenever the chained stages change, and know that two different continuations of one
	 * versioned pipe share its version: prefer declaring the version once, on the full chain you deploy
	 * (`pipe(name, { version })(...).pipe(...)`). A value annotated `Pipe<Entry, Output>` or `UntypedPipe` has
	 * no `.pipe` in its type: keep the type the declaration infers.
	 * @throws EsteiraError "declaration" when a stage is invalid (its path counts the stages of this pipe), when a
	 * key repeats one of this pipe ("duplicate-name"), or with no stage ("empty-pipe").
	 * @example
	 * const order = pipe<{ id: string }>("order")({ user: (s) => findUser(s.input.id) }, { cart: (s) => cartOf(s.user) });
	 * const checkout = order.pipe({ total: (s) => sum(s.cart) }, { receipt: (s) => issue(s.user, s.total) });
	 */
	readonly pipe: Chain<BaseOf<E, P, St>, E, unknown, P, St, M>;
}

/**
 * The call that receives 1 to 12 stages over the state B, after the stages Pre: pipe(name)(...) (Pre = []) and
 * pipe.pipe(...) (Pre = its stages). The last stage is checked against O; the output is O, or inferred when O
 * is unknown.
 */
export interface Chain<B, E, O, P, Pre, M extends Mode> {
	<const R1 extends Stage<B, M, unknown>>(
		r1: R1 & Check<R1, B, O>,
	): Chained<E, Out<O, R1>, P, Join<Pre, [R1]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, O>,
	): Chained<E, Out<O, R2>, P, Join<Pre, [R1, R2]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, O>,
	): Chained<E, Out<O, R3>, P, Join<Pre, [R1, R2, R3]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, O>,
	): Chained<E, Out<O, R4>, P, Join<Pre, [R1, R2, R3, R4]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 & Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, O>,
	): Chained<E, Out<O, R5>, P, Join<Pre, [R1, R2, R3, R4, R5]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				O
			>,
	): Chained<E, Out<O, R6>, P, Join<Pre, [R1, R2, R3, R4, R5, R6]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
		const R7 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				O
			>,
	): Chained<E, Out<O, R7>, P, Join<Pre, [R1, R2, R3, R4, R5, R6, R7]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
		const R7 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>,
			M,
			unknown
		>,
		const R8 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				O
			>,
	): Chained<E, Out<O, R8>, P, Join<Pre, [R1, R2, R3, R4, R5, R6, R7, R8]>, M>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
		const R7 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>,
			M,
			unknown
		>,
		const R8 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M,
			unknown
		>,
		const R9 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				O
			>,
	): Chained<
		E,
		Out<O, R9>,
		P,
		Join<Pre, [R1, R2, R3, R4, R5, R6, R7, R8, R9]>,
		M
	>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
		const R7 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>,
			M,
			unknown
		>,
		const R8 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M,
			unknown
		>,
		const R9 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M,
			unknown
		>,
		const R10 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				unknown
			>,
		r10: R10 &
			Check<
				R10,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9>,
				O
			>,
	): Chained<
		E,
		Out<O, R10>,
		P,
		Join<Pre, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10]>,
		M
	>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
		const R7 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>,
			M,
			unknown
		>,
		const R8 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M,
			unknown
		>,
		const R9 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M,
			unknown
		>,
		const R10 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M,
			unknown
		>,
		const R11 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9> &
				Added<R10>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				unknown
			>,
		r10: R10 &
			Check<
				R10,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9>,
				unknown
			>,
		r11: R11 &
			Check<
				R11,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9> &
					Added<R10>,
				O
			>,
	): Chained<
		E,
		Out<O, R11>,
		P,
		Join<Pre, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11]>,
		M
	>;
	<
		const R1 extends Stage<B, M, unknown>,
		const R2 extends Stage<B & Added<R1>, M, unknown>,
		const R3 extends Stage<B & Added<R1> & Added<R2>, M, unknown>,
		const R4 extends Stage<B & Added<R1> & Added<R2> & Added<R3>, M, unknown>,
		const R5 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M,
			unknown
		>,
		const R6 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M,
			unknown
		>,
		const R7 extends Stage<
			B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>,
			M,
			unknown
		>,
		const R8 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M,
			unknown
		>,
		const R9 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M,
			unknown
		>,
		const R10 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M,
			unknown
		>,
		const R11 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9> &
				Added<R10>,
			M,
			unknown
		>,
		const R12 extends Stage<
			B &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9> &
				Added<R10> &
				Added<R11>,
			M,
			unknown
		>,
	>(
		r1: R1 & Check<R1, B, unknown>,
		r2: R2 & Check<R2, B & Added<R1>, unknown>,
		r3: R3 & Check<R3, B & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, B & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, B & Added<R1> & Added<R2> & Added<R3> & Added<R4>, unknown>,
		r6: R6 &
			Check<
				R6,
				B & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				unknown
			>,
		r8: R8 &
			Check<
				R8,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				unknown
			>,
		r9: R9 &
			Check<
				R9,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8>,
				unknown
			>,
		r10: R10 &
			Check<
				R10,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9>,
				unknown
			>,
		r11: R11 &
			Check<
				R11,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9> &
					Added<R10>,
				unknown
			>,
		r12: R12 &
			Check<
				R12,
				B &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7> &
					Added<R8> &
					Added<R9> &
					Added<R10> &
					Added<R11>,
				O
			>,
	): Chained<
		E,
		Out<O, R12>,
		P,
		Join<Pre, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11, R12]>,
		M
	>;
}

/** The call that receives the stages of a pipe: from 1 to 12; above that, continue with .pipe(...) or nest pipes. */
export type Declarator<E, O, P, M extends Mode> = Chain<
	S0<E, P>,
	E,
	O,
	P,
	[],
	M
>;

/** The options of pipe(name, options) and pipe.sync(name, options); reachable as the second parameter of `pipe`. */
export interface PipeOptions<E = unknown, O = unknown> {
	/**
	 * A Standard Schema (zod, valibot, arktype, ...) for the input of a run: run, start and runFrom validate it
	 * before anything runs (resume does not: the snapshot keeps the validated input), and what the schema gives
	 * back is the input. A value it refuses fails with EsteiraError "invalid-value" (failureOf phase "input"),
	 * with no event. Its output type is the Entry of the pipe, inferred when the pipe has no type arguments.
	 * @example pipe("order", { input: z.object({ id: z.string() }) })({ load: (s) => find(s.input.id) });
	 */
	readonly input?: StandardSchema<unknown, E>;
	/**
	 * A Standard Schema for the output of a run, validated after the last stage (also on resume): what it gives
	 * back is the output, and a value it refuses fails the run with EsteiraError "invalid-value" (failureOf phase
	 * "output"), which compensates like any failure. `.pipe(...)` keeps it, like the input schema: it continues
	 * the same pipe, so the schema checks the output of its last stage.
	 */
	readonly output?: StandardSchema<unknown, O>;
	/**
	 * The version stored in snapshots, in place of the hash of the pipe's structure. resume accepts a snapshot
	 * when its version equals this one, whatever changed in the steps (bodies, order), and throws EsteiraError
	 * "snapshot-mismatch" with reason "version" otherwise. Change it when old snapshots must no longer resume.
	 * @example pipe<Order>("checkout", { version: "2026-11" })({ total: (s) => s.input.amount });
	 */
	readonly version?: string;
	/**
	 * Migrations of old snapshots, by the version they migrate from (a manual version, or a structural hash
	 * "1:…" as old snapshots carry it). resume (and pipe.cancel) runs the migration of a snapshot's version,
	 * then the one of the version it returned, until the snapshot has the version of this pipe; then it is
	 * checked as usual. Each migration returns the snapshot with the next version written in it, so one may
	 * skip versions. Migrations must be synchronous and pure (they may run more than once per resume); what
	 * one throws rises as it is (failureOf phase "snapshot"). A result that is not a snapshot is
	 * EsteiraError "snapshot-mismatch" "shape", one of another pipe is "pipe", and a chain that does not move
	 * forward is "version". Not part of the JSON spec: toJSON leaves it out.
	 * @example
	 * pipe<Order>("checkout", {
	 *   version: "3",
	 *   migrate: {
	 *     "1": (s) => ({ ...s, version: "2", state: renameCharge(s.state) }),
	 *     "2": (s) => ({ ...s, version: "3" }),
	 *   },
	 * })(...stages);
	 */
	readonly migrate?: {
		readonly [fromVersion: string]: (snapshot: SnapshotData) => SnapshotData;
	};
}

/** The type of `pipe`: declares async pipes and sync pipes (pipe.sync). Pipes from JSON come from fromJSON in @esteira/core/spec. */
export interface PipeFactory {
	/**
	 * Declares an async pipe: pipe<Entry, Output, Parent>(name, options?)(stage1, ..., stage12); continue past 12 with `.pipe(...stages)`.
	 * `options.version` replaces the structural hash in snapshots, and `options.migrate` carries old snapshots
	 * forward (see the README, "Snapshots").
	 * @throws EsteiraError "declaration" when the name is not a non-empty string ("invalid-pipe-name"), or
	 * options.version is not a non-empty string or options.migrate is not { [fromVersion]: function } without
	 * the version of the pipe itself ("invalid-option").
	 * @example
	 * const greet = pipe<{ id: number }>("greet", { version: "2" })({ hello: (s) => `hi ${s.input.id}` });
	 * await greet.run({ id: 1 });
	 */
	<E, O = unknown, P = unknown>(
		name: string,
		options?: PipeOptions<E, O>,
	): Declarator<E, O, P, "async">;
	/**
	 * Declares a sync pipe: run returns the output directly; no timeout, retry delay nor concurrency.
	 * `options.version` and `options.migrate` work as in pipe(name, options).
	 * @throws EsteiraError "declaration" when the name is not a non-empty string ("invalid-pipe-name"), or
	 * options.version is not a non-empty string or options.migrate is not { [fromVersion]: function } without
	 * the version of the pipe itself ("invalid-option").
	 * @example
	 * const price = pipe.sync<{ base: number }>("price")({ tax: (s) => s.input.base * 0.1 }, { total: (s) => s.input.base + s.tax });
	 * price.run({ base: 100 }); // 110
	 */
	sync<E, O = unknown, P = unknown>(
		name: string,
		options?: PipeOptions<E, O>,
	): Declarator<E, O, P, "sync">;
}

/**
 * The type of fromJSON (@esteira/core/spec). It lives apart from `pipe` so that a program that only declares
 * pipes in TypeScript does not carry the code that validates and builds JSON specs.
 */
export interface FromJSON {
	/**
	 * Builds a pipe from a JSON spec and a registry (0.3): "use", "pipe" and codec names are looked up in the
	 * registry; "from", "when" and "strategy" are paths into the state ("$orders.method"). The pipe has no
	 * static types; its mode comes from spec.mode ("async" by default).
	 * @throws EsteiraError "invalid-spec" with every issue in details.issues (see validateSpec in @esteira/core/spec).
	 * @example
	 * const p = fromJSON(
	 *   { name: "greet", stages: [{ user: { use: "findUser", from: "$input.id" } }, { hello: { use: "greet" } }] },
	 *   { functions: { findUser, greet: (s) => `hi ${s.user.name}` } },
	 * );
	 * await p.run({ id: 1 });
	 */
	(
		spec: PipeSpec & { readonly mode: "sync" },
		registry: Registry,
	): Chained<unknown, unknown, unknown, unknown, "sync">;
	(
		spec: PipeSpec & { readonly mode?: "async" },
		registry: Registry,
	): Chained<unknown, unknown, unknown, unknown, "async">;
	(
		spec: PipeSpec,
		registry: Registry,
	): Chained<unknown, unknown, unknown, unknown, Mode>;
}
