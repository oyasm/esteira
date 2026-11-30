/**
 * The declarator: `pipe<Entry, Output, Parent>(name)(stage1, ..., stage12)`, the factory that hands it out,
 * and `Added`, the state each stage adds (rule A1: `any` while a stage is still its provisional constraint).
 * The twelve overloads of Declarator stay together in this one file, above the ~400-line target, because they
 * are one signature written twelve times (a variadic tuple does not infer later stages; see
 * docs/plans/prova-tipos) and must change together. Each overload threads the state with `Added` and
 * validates each parameter with `Check` (rule A2, check.ts).
 * `Added` is declared here and not in stage.ts on purpose: a generic alias referenced through an import gets
 * its own instantiation cache entry, and the overloads reference `Added` 78 times, which cost about 900
 * extra instantiations (3%) in tests/type-perf when it was imported. Layer: declare (types only).
 */
import type { Mode } from "../../domain/node";
import type { Check } from "./check";
import type { Pipe, UntypedPipe, WithParent } from "./core";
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

/** The call that receives the stages of a pipe: from 1 to 12; above that, nest pipes. */
export interface Declarator<E, O, P, M extends Mode> {
	<const R1 extends Stage<S0<E, P>, M>>(
		r1: R1 & Check<R1, S0<E, P>, O>,
	): Pipe<E, O, P, [R1], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, O>,
	): Pipe<E, O, P, [R1, R2], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, O>,
	): Pipe<E, O, P, [R1, R2, R3], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, O>,
	): Pipe<E, O, P, [R1, R2, R3, R4], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, O>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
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
				S0<E, P> &
					Added<R1> &
					Added<R2> &
					Added<R3> &
					Added<R4> &
					Added<R5> &
					Added<R6> &
					Added<R7>,
				O
			>,
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
		const R10 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
		const R10 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M
		>,
		const R11 extends Stage<
			S0<E, P> &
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
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11], M>;
	<
		const R1 extends Stage<S0<E, P>, M>,
		const R2 extends Stage<S0<E, P> & Added<R1>, M>,
		const R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>,
		const R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>,
		const R5 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
			M
		>,
		const R6 extends Stage<
			S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
			M
		>,
		const R7 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6>,
			M
		>,
		const R8 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7>,
			M
		>,
		const R9 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8>,
			M
		>,
		const R10 extends Stage<
			S0<E, P> &
				Added<R1> &
				Added<R2> &
				Added<R3> &
				Added<R4> &
				Added<R5> &
				Added<R6> &
				Added<R7> &
				Added<R8> &
				Added<R9>,
			M
		>,
		const R11 extends Stage<
			S0<E, P> &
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
			M
		>,
		const R12 extends Stage<
			S0<E, P> &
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
			M
		>,
	>(
		r1: R1 & Check<R1, S0<E, P>, unknown>,
		r2: R2 & Check<R2, S0<E, P> & Added<R1>, unknown>,
		r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, unknown>,
		r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, unknown>,
		r5: R5 &
			Check<
				R5,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>,
				unknown
			>,
		r6: R6 &
			Check<
				R6,
				S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>,
				unknown
			>,
		r7: R7 &
			Check<
				R7,
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
				S0<E, P> &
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
	): Pipe<E, O, P, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11, R12], M>;
}

/** The options of pipe(name, options) and pipe.sync(name, options); reachable as the second parameter of `pipe`. */
export interface PipeOptions {
	/**
	 * The version stored in snapshots, in place of the hash of the pipe's structure. resume accepts a snapshot
	 * when its version equals this one, whatever changed in the steps (bodies, order), and throws EsteiraError
	 * "snapshot-mismatch" with reason "version" otherwise. Change it when old snapshots must no longer resume.
	 * @example pipe<Order>("checkout", { version: "2026-11" })({ total: (s) => s.input.amount });
	 */
	readonly version?: string;
}

/** The type of `pipe`: declares async pipes, sync pipes (pipe.sync) and pipes from JSON (pipe.fromJSON). */
export interface PipeFactory {
	/**
	 * Declares an async pipe: pipe<Entry, Output, Parent>(name, options?)(stage1, ..., stage12).
	 * `options.version` replaces the structural hash in snapshots (see the README, "Snapshots").
	 * @throws EsteiraError "declaration" when the name is not a non-empty string ("invalid-pipe-name") or
	 * options.version is not a non-empty string ("invalid-option").
	 * @example
	 * const greet = pipe<{ id: number }>("greet", { version: "2" })({ hello: (s) => `hi ${s.input.id}` });
	 * await greet.run({ id: 1 });
	 */
	<E, O = unknown, P = unknown>(
		name: string,
		options?: PipeOptions,
	): Declarator<E, O, P, "async">;
	/**
	 * Declares a sync pipe: run returns the output directly; no timeout, retry delay nor concurrency.
	 * `options.version` works as in pipe(name, options).
	 * @throws EsteiraError "declaration" when the name is not a non-empty string ("invalid-pipe-name") or
	 * options.version is not a non-empty string ("invalid-option").
	 * @example
	 * const price = pipe.sync<{ base: number }>("price")({ tax: (s) => s.input.base * 0.1 }, { total: (s) => s.input.base + s.tax });
	 * price.run({ base: 100 }); // 110
	 */
	sync<E, O = unknown, P = unknown>(
		name: string,
		options?: PipeOptions,
	): Declarator<E, O, P, "sync">;
	/**
	 * Builds a pipe from a JSON spec and a registry (0.3): "use", "pipe" and codec names are looked up in the
	 * registry; "from", "when" and "strategy" are paths into the state ("$orders.method"). The pipe has no
	 * static types; its mode comes from spec.mode ("async" by default).
	 * @throws EsteiraError "invalid-spec" with every issue in details.issues (see validateSpec in @esteira/core/spec).
	 * @example
	 * const p = pipe.fromJSON(
	 *   { name: "greet", stages: [{ user: { use: "findUser", from: "$input.id" } }, { hello: { use: "greet" } }] },
	 *   { functions: { findUser, greet: (s) => `hi ${s.user.name}` } },
	 * );
	 * await p.run({ id: 1 });
	 */
	fromJSON(
		spec: PipeSpec & { readonly mode: "sync" },
		registry: Registry,
	): UntypedPipe<"sync">;
	fromJSON(
		spec: PipeSpec & { readonly mode?: "async" },
		registry: Registry,
	): UntypedPipe<"async">;
	fromJSON(spec: PipeSpec, registry: Registry): UntypedPipe<Mode>;
}
