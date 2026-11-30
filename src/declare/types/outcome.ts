/**
 * The outcome of pipe.start(): ok with the output, suspended with the snapshot and the waits, or the error the
 * run failed with. Layer: declare (types only).
 */
import type { WaitInfo } from "../../domain/snapshot";
import type { pipeTypes } from "./core";
import type { Snapshot } from "./snapshot";

type OutputOf<Pp> = Pp extends { readonly [pipeTypes]: { out: infer O } }
	? O
	: unknown;

/**
 * How a run of the pipe P ended, as pipe.start() gives it (it never rejects): discriminated by `status`.
 * @example
 * const outcome = await flow.start(input);
 * if (outcome.status === "suspended") await store.save(outcome.snapshot, outcome.waits);
 */
export type RunOutcome<P> =
	| {
			/** The run finished. */
			status: "ok";
			/** The output of the pipe. */
			output: OutputOf<P>;
	  }
	| {
			/** The run stopped at waits without their signal; everything that did not depend on them ended. */
			status: "suspended";
			/** The snapshot to resume from, with the waits in snapshot.suspended (built even without onSnapshot). */
			snapshot: Snapshot<P>;
			/** The waits, in the order they suspended: path, token, data and deadline of each. */
			waits: readonly WaitInfo[];
	  }
	| {
			/** The run failed. */
			status: "error";
			/** The error it failed with, unwrapped (failureOf(error) tells where). */
			error: unknown;
			/** The last snapshot taken before the failure, when onSnapshot was given. */
			snapshot?: Snapshot<P>;
	  };
