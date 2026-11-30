// Variante A: nós como objeto literal dentro da forma variádica (overloads gerados).
export type Mode = "async" | "sync";
declare const brand: unique symbol;
declare const parentKey: unique symbol;
export type WithParent<P> = { readonly [parentKey]?: P };
export type ParentOf<S> = S extends { readonly [parentKey]?: infer P } ? P : unknown;
export interface Context<Parent> { signal: AbortSignal; attempt: number; path: string; runId: string; parent: Parent }
type Ctx<S> = Context<ParentOf<S>>;
type Prim = string | number | boolean | bigint | symbol | null | undefined | void;
export type SyncValue = Prim | (object & { then?: never });
type Ret<M extends Mode> = M extends "sync" ? SyncValue : unknown;
type AllowedMode<M extends Mode> = M extends "sync" ? "sync" : Mode;

// ---------- pipe value ----------
export interface Brand<E, O, P, M extends Mode, St> { in: (e: E) => void; entry: E; out: O; needs: (p: P) => void; mode: M; stages: St }
export interface Pipe<E, O, P, M extends Mode, St extends readonly unknown[]> {
	readonly [brand]: Brand<E, O, P, M, St>;
	readonly name: string;
	readonly mode: M;
	run(input: E, ...parent: unknown extends P ? [] : [options: { parent: P }]): M extends "sync" ? O : Promise<O>;
}
// a pipe accepted in a slot: whole state goes in as entry (in), parent must accept the state (needs)
type PipeSlot<S, M extends Mode> = { readonly [brand]: { in: (e: S) => void; needs: (p: S) => void; mode: AllowedMode<M> } };
type PipeAny<S, M extends Mode> = { readonly [brand]: { in: (e: never) => void; needs: (p: S) => void; mode: AllowedMode<M> } };

// ---------- node shapes (object literals) ----------
export type Fn<S, M extends Mode> = (state: S, ctx: Ctx<S>) => Ret<M>;
export type Mount<S, M extends Mode> = { pipe: PipeAny<S, M>; from: (state: S, ctx: Ctx<S>) => unknown };
export type Target<S, M extends Mode> = Fn<S, M> | PipeSlot<S, M> | Mount<S, M>;
type Retry<M extends Mode> = { times: number; delay?: M extends "sync" ? never : number | ((attempt: number) => number) };
export type Run<S, M extends Mode> = {
	run: Target<S, M>;
	retry?: Retry<M>;
	timeout?: M extends "sync" ? never : number;
	// codec: inline lambdas need annotated parameters (v: Date) / (x: string); consistency with run is checked in CheckNode
	encode?: (value: never) => unknown;
	decode?: (data: never) => unknown;
	codec?: Codec<any, any>;
	snapshot?: false;
	capture?: boolean;
};
export type When<S, M extends Mode> = { when: (state: S, ctx: Ctx<S>) => boolean; then: Target<S, M> | Run<S, M> };
export type Strategy<S, M extends Mode> = {
	strategy: (state: S, ctx: Ctx<S>) => string;
	cases: { readonly [k: string]: Case<S, M> };
	otherwise?: Case<S, M>;
};
type Case<S, M extends Mode> = Target<S, M> | Run<S, M> | When<S, M>;
export type NodeV<S, M extends Mode> = Target<S, M> | Run<S, M> | When<S, M> | Strategy<S, M>;

type Forbidden = "/" | ":" | "+" | "(" | ")";
type Guard<S> = { readonly [K in keyof S as string extends K ? never : K]?: never } & { readonly [k: `${string}${Forbidden}${string}`]: never; readonly [k: `$${string}`]: never; readonly [k: `~${string}`]: never; readonly ""?: never; readonly parallel?: never };
export type Keyed<S, M extends Mode> = { readonly [k: string]: NodeV<S, M> } & Guard<S>;
export type ParallelStage<S, M extends Mode> = { parallel: { readonly [k: string]: NodeV<S, M> } & Guard<S>; concurrency?: M extends "sync" ? never : number };
export type Stage<S, M extends Mode> = Keyed<S, M> | ParallelStage<S, M>;

// ---------- outputs ----------
export type OutOf<V> =
	V extends { readonly [brand]: { out: infer O } } ? O
	: V extends (...a: any[]) => infer R ? Awaited<R>
	: V extends { strategy: any; cases: infer C } ? OutOf<C[keyof C]> | (V extends { otherwise: infer W } ? OutOf<W> : never)
	: V extends { when: any; then: infer T } ? OutOf<T> | undefined
	: V extends { run: infer T } ? OutOf<T>
	: V extends { pipe: infer Pp; from: any } ? OutOf<Pp>
	: never;
// Rule A1: while R is still the provisional constraint (first pass of overload resolution, before the lambdas are
// checked), the state it adds is `any`. Otherwise non-lambda values in later stages (fetchOrders, { pipe: enrich })
// are checked against a state without the earlier keys, the overload is rejected and R1 falls back to its constraint.
type Loose = any;
export type Added<R> = R extends { parallel: infer B; } ? (string extends keyof B ? Loose : { [K in keyof B]: OutOf<B[K]> }) : string extends keyof R ? Loose : { [K in keyof R]: OutOf<R[K]> };
export type LastOut<R> = R extends { parallel: infer B } ? { [K in keyof B]: OutOf<B[K]> } : OutOf<R[keyof R]>;

// ---------- validation (intersected into the parameter; unknown when ok) ----------
export interface Codec<V, W> { readonly "~codec": { encode: (v: V) => W; decode: (x: W) => V } }
export declare function codec<V, W>(encode: (value: V) => W, decode: (data: W) => V): Codec<V, W>;
type CodecErr<O> = { "esteira: the codec does not match the step output": O };
type CodecCheck<V, O> =
	(V extends { encode: (v: infer A) => infer W } ? ([O] extends [A] ? (V extends { decode: (x: any) => infer D } ? ([D] extends [O] ? unknown : { decode: (data: W) => O }) : { decode: (data: W) => O }) : { encode: (value: O) => unknown }) : unknown)
	& (V extends { codec: Codec<infer A, any> } ? ([O] extends [A] ? ([A] extends [O] ? unknown : { codec: CodecErr<O> }) : { codec: CodecErr<O> }) : unknown);
export type EncOf<V> = V extends { encode: (v: any) => infer W } ? W : V extends { codec: Codec<any, infer W> } ? W : OutOf<V>;
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;
type CheckNode<V, S> =
	V extends { strategy: (...a: any[]) => infer K; cases: infer C } ?
		(string extends K ? (V extends { otherwise: any } ? unknown : { "esteira: a strategy over string needs otherwise": never })
		: [Exclude<K, keyof C>] extends [never] ? unknown : { cases: { [X in Exclude<K, keyof C> & string]: "esteira: missing case" } })
		& { cases: { [X in keyof C]: CheckNode<C[X], S> } }
	: V extends { when: any; then: infer T } ? { then: CheckNode<T, S> }
	: V extends { run: infer T } ? { run: CheckNode<T, S> } & CodecCheck<V, OutOf<T>>
	: V extends { pipe: { readonly [brand]: { entry: infer E } }; from: (...a: any[]) => infer X } ? ([X] extends [E] ? unknown : { from: (state: S) => E })
	: unknown;
type Many = { "esteira: a stage needs exactly one key; use { parallel: {...} } for several": never };
type Empty = { "esteira: a stage needs exactly one key": never };
type OutErr<O> = { "esteira: the last stage does not return the declared Output": O };
type OutOk<X, O> = unknown extends O ? unknown : [X] extends [O] ? unknown : OutErr<O>;
type ParCheck<R, S, O> = R extends { parallel: infer B } ? { parallel: { [J in keyof B]: CheckNode<B[J], S> } & OutOk<{ [J in keyof B]: OutOf<B[J]> }, O> } : never;
type KeyedCheck<R, S, O> = ([keyof R] extends [never] ? Empty : true extends IsUnion<keyof R> ? Many : unknown) & { [K in keyof R]: CheckNode<R[K], S> & OutOk<OutOf<R[K]>, O> };
// Rule A2: the check is split into two distributive conditionals on R, each with one non-trivial branch and the
// other `unknown`. A single conditional with two non-trivial branches makes R fall back to its constraint.
type ParPart<R, S, O> = R extends { parallel: any } ? ParCheck<R, S, O> : unknown;
type KeyedPart<R, S, O> = R extends { parallel: any } ? unknown : KeyedCheck<R, S, O>;
export type Check<R, S, M extends Mode, O> = ParPart<R, S, O> & KeyedPart<R, S, O>;

// ---------- declarator ----------
type S0<E, P> = { input: E } & WithParent<P>;
export interface Declarator<E, O, P, M extends Mode> {
	<R1 extends Stage<S0<E, P>, M>>(r1: R1 & Check<R1, S0<E, P>, M, O>): Pipe<E, O, P, M, [R1]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, O>): Pipe<E, O, P, M, [R1, R2]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, O>): Pipe<E, O, P, M, [R1, R2, R3]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>, R7 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, unknown>, r7: R7 & Check<R7, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6, R7]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>, R7 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M>, R8 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, unknown>, r7: R7 & Check<R7, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M, unknown>, r8: R8 & Check<R8, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6, R7, R8]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>, R7 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M>, R8 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M>, R9 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, unknown>, r7: R7 & Check<R7, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M, unknown>, r8: R8 & Check<R8, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M, unknown>, r9: R9 & Check<R9, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6, R7, R8, R9]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>, R7 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M>, R8 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M>, R9 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M>, R10 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, unknown>, r7: R7 & Check<R7, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M, unknown>, r8: R8 & Check<R8, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M, unknown>, r9: R9 & Check<R9, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M, unknown>, r10: R10 & Check<R10, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>, R7 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M>, R8 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M>, R9 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M>, R10 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9>, M>, R11 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9> & Added<R10>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, unknown>, r7: R7 & Check<R7, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M, unknown>, r8: R8 & Check<R8, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M, unknown>, r9: R9 & Check<R9, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M, unknown>, r10: R10 & Check<R10, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9>, M, unknown>, r11: R11 & Check<R11, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9> & Added<R10>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11]>;
	<R1 extends Stage<S0<E, P>, M>, R2 extends Stage<S0<E, P> & Added<R1>, M>, R3 extends Stage<S0<E, P> & Added<R1> & Added<R2>, M>, R4 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M>, R5 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M>, R6 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M>, R7 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M>, R8 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M>, R9 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M>, R10 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9>, M>, R11 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9> & Added<R10>, M>, R12 extends Stage<S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9> & Added<R10> & Added<R11>, M>>(r1: R1 & Check<R1, S0<E, P>, M, unknown>, r2: R2 & Check<R2, S0<E, P> & Added<R1>, M, unknown>, r3: R3 & Check<R3, S0<E, P> & Added<R1> & Added<R2>, M, unknown>, r4: R4 & Check<R4, S0<E, P> & Added<R1> & Added<R2> & Added<R3>, M, unknown>, r5: R5 & Check<R5, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4>, M, unknown>, r6: R6 & Check<R6, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5>, M, unknown>, r7: R7 & Check<R7, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6>, M, unknown>, r8: R8 & Check<R8, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7>, M, unknown>, r9: R9 & Check<R9, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8>, M, unknown>, r10: R10 & Check<R10, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9>, M, unknown>, r11: R11 & Check<R11, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9> & Added<R10>, M, unknown>, r12: R12 & Check<R12, S0<E, P> & Added<R1> & Added<R2> & Added<R3> & Added<R4> & Added<R5> & Added<R6> & Added<R7> & Added<R8> & Added<R9> & Added<R10> & Added<R11>, M, O>): Pipe<E, O, P, M, [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11, R12]>;
}
export declare const pipe: { <E, O = unknown, P = unknown>(name: string): Declarator<E, O, P, "async">; sync<E, O = unknown, P = unknown>(name: string): Declarator<E, O, P, "sync"> };

// ---------- derived ----------
type StateFrom<St, Acc> = St extends readonly [infer H, ...infer T] ? StateFrom<T, Acc & Added<H>> : Acc;
type StageKeys<R> = R extends { parallel: infer B } ? keyof B : keyof R;
export type StepsOf<Pp> = Pp extends { readonly [brand]: { stages: infer St extends readonly unknown[] } } ? StageKeys<St[number]> & string : never;
type AtWalk<St, K, Acc> = St extends readonly [infer H, ...infer T] ? (K extends StageKeys<H> ? Acc : AtWalk<T, K, Acc & Added<H>>) : never;
export type StateAt<Pp, K extends StepsOf<Pp>> = Pp extends { readonly [brand]: { entry: infer E; stages: infer St } } ? AtWalk<St, K, { input: E }> : never;
export type StateOf<Pp> = Pp extends { readonly [brand]: { entry: infer E; stages: infer St } } ? StateFrom<St, { input: E }> : never;
type FirstKey<R> = R extends { parallel: infer B } ? keyof B : keyof R;
type Encoded<R> = R extends { parallel: infer B } ? { [K in keyof B]: EncOf<B[K]> } : { [K in keyof R]: EncOf<R[K]> };
type SnapWalk<St, E, Acc> = St extends readonly [infer H, ...infer T] ? { at: FirstKey<H> & string; state: Acc } | SnapWalk<T, E, Acc & Encoded<H>> : { at: null; state: Acc };
export type Snapshot<Pp> = Pp extends { readonly [brand]: { entry: infer E; stages: infer St } } ? { pipe: string; runId: string; input: E } & SnapWalk<St, E, {}> : never;
