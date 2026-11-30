/**
 * The typed snapshot of a run, discriminated by the stage to resume from, and its plain runtime form.
 * Layer: declare (types only).
 */
import type { TrailEntry } from "../../domain/context";
import type { pipeTypes } from "./core";
import type { EncOf } from "./stage";
import type { StageKeys } from "./state";

type StoredEncoded<R> = {
	[K in keyof R as R[K] extends { snapshot: false } ? never : K]: EncOf<R[K]>;
};
/** A failure as a snapshot stores it. */
type StoredError = { name: string; message: string };
type StoredOutcomes<R> = {
	[K in keyof R as R[K] extends { snapshot: false } ? never : K]:
		| { ok: true; value: EncOf<R[K]> }
		| { ok: false; error: StoredError };
};
type Encoded<R> = R extends { parallel: infer B }
	? R extends { settle: true }
		? StoredOutcomes<B>
		: StoredEncoded<B>
	: StoredEncoded<R>;
/** Outputs below the top level, by path. */
export type NestedState = {
	readonly [path: `${string}/${string}`]: unknown;
	readonly [path: `${string}:${string}`]: unknown;
};
type SnapWalk<St, Acc> = St extends readonly [infer H, ...infer T]
	?
			| { at: StageKeys<H> & string; state: Acc & NestedState }
			| SnapWalk<T, Acc & Encoded<H>>
	: { at: null; state: Acc & NestedState };
/**
 * A snapshot of a run, discriminated by `at` (the top-level stage to resume from, or null when finished).
 * Values are in their encoded form; steps with snapshot: false are left out.
 */
export type Snapshot<Pp> = Pp extends {
	readonly [pipeTypes]: { entry: infer E; stages: infer St };
}
	? {
			/** Name of the pipe it belongs to. */
			pipe: string;
			/** Hash of the pipe structure; resume rejects a snapshot whose version differs. */
			version: string;
			/** Id of the run; resume keeps it. */
			runId: string;
			/** The entry the run was given. */
			input: E;
			/** Nodes already finished, in order. */
			trail: readonly TrailEntry[];
		} & SnapWalk<St, unknown>
	: never;

/** The runtime form of every Snapshot<P>: plain data. */
export interface SnapshotData {
	readonly pipe: string;
	readonly version: string;
	readonly runId: string;
	readonly input: unknown;
	readonly at: string | null;
	readonly state: { readonly [path: string]: unknown };
	readonly trail: readonly TrailEntry[];
}
