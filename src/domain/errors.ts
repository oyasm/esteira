/**
 * Errors raised by Esteira itself, and the failure information of an error that made a run fail.
 * Every failure of the library is one class, EsteiraError, discriminated by `code` with details typed by
 * code. Errors from steps rise unwrapped, so instanceof keeps working; where a failure happened is kept
 * aside, in a WeakMap, and read with failureOf(error). The error object itself is never touched.
 * Layer: domain.
 */

import {
	type EsteiraErrorCode,
	type EsteiraErrorDetails,
	messageOf,
} from "./error-details";

/**
 * Where a failure started.
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
export type FailurePhase =
	/** The function of a step threw, or a step failed with EsteiraError "timeout" or "sync-violation". */
	| "step"
	/** The from of a mounted pipe, or the map of a map node, threw (or the map gave no array). */
	| "select"
	/** The selector of a strategy or the predicate of a when threw, or EsteiraError "unmatched-case". */
	| "choice"
	/** The snapshot hook (onSnapshot, encode, decode) threw, or resume got EsteiraError "snapshot-mismatch". */
	| "snapshot"
	/** The run signal was aborted. */
	| "abort"
	/** The input of the run did not match the input schema of the pipe (EsteiraError "invalid-value"). */
	| "input"
	/** The output of the run did not match the output schema of the pipe (EsteiraError "invalid-value"). */
	| "output"
	/**
	 * resume refused a signal: the validate of its wait threw (or rejected) on the payload. Nothing ran, the
	 * snapshot is still valid and the run still waits; path is the path of the wait.
	 */
	| "signal";

/** Where and how a run failed, from failureOf(error). */
export interface FailureInfo {
	/** Name of the pipe whose run failed. */
	readonly pipe: string;
	/** Full path of the node where the failure started. */
	readonly path: string;
	/** Attempt of that node (1 without retry). */
	readonly attempt: number;
	/**
	 * What was running when the failure started: the step, a from, a choice, the snapshot hook, an abort, or
	 * the validate of a wait refusing a signal.
	 */
	readonly phase: FailurePhase;
	/** The last snapshot taken before the failure, when onSnapshot was given (0.2). */
	readonly snapshot?: unknown;
	/**
	 * Present when the run compensated (saga): the undo functions that failed, in the order they ran (empty
	 * when every undo succeeded). A failed undo does not stop the others, and the run still rejects with the
	 * original error.
	 */
	readonly compensation?: readonly CompensationFailure[];
}

/** An undo that failed while a run (or pipe.cancel) compensated: the path of its node and what it threw. */
export interface CompensationFailure {
	/** Full path of the node whose undo failed. */
	readonly path: string;
	/** What the undo threw (or rejected with). */
	readonly error: unknown;
}

export type {
	DeclarationCode,
	EsteiraErrorCode,
	EsteiraErrorDetails,
	SnapshotMismatchReason,
	SpecIssue,
	SyncViolationReason,
} from "./error-details";

/** An EsteiraError of one code: the shape `e.code === code` narrows to. */
interface EsteiraErrorOf<C extends EsteiraErrorCode> extends Error {
	/** Always "EsteiraError". */
	readonly name: "EsteiraError";
	/** Which failure of the library it is; narrows `details`. */
	readonly code: C;
	/** What failed, typed by `code`. */
	readonly details: EsteiraErrorDetails[C];
}

/**
 * A failure of the library itself (errors thrown by your steps rise unwrapped). One class, discriminated by
 * `code`; checking the code narrows `details`:
 * - "timeout": a step did not finish within its timeout (`details.path`, `details.timeout`);
 * - "unmatched-case": a strategy got a key with no case and has no otherwise (`details.path`, `details.key`);
 * - "sync-violation": something async reached a sync pipe (`details.path`, `details.reason`);
 * - "declaration": a pipe declaration cannot run (`details.code`, `details.pipe`, `details.path`);
 * - "invalid-spec": fromJSON got a spec it cannot load (`details.issues`);
 * - "snapshot-mismatch": resume got a snapshot this pipe cannot resume (`details.reason`);
 * - "suspended": the run reached a wait without its signal (`details.snapshot`, `details.waits`);
 * - "invalid-value": a value did not match its Standard Schema: the input or the output of a run, or the
 *   payload of a signal (`details.at`, `details.path`, `details.issues`);
 * - "unmet": a node with retry.until used every attempt and its output never satisfied it (`details.path`,
 *   `details.attempts`);
 * - "dependency": a branch of a group with settle did not run because a branch it needs failed or was skipped
 *   (`details.path`, `details.needs`): the error of that branch's outcome, never what a run rejects with;
 * - "conflict": a durable engine cannot apply a command to a run (`details.reason`, `details.runId`).
 *
 * @example
 * try {
 *   await checkout.run(input);
 * } catch (e) {
 *   if (e instanceof EsteiraError && e.code === "timeout") console.log(e.details.path, e.details.timeout);
 * }
 */
export type EsteiraError<C extends EsteiraErrorCode = EsteiraErrorCode> = {
	[K in C]: EsteiraErrorOf<K>;
}[C];

/** The EsteiraError class: its instances are typed as the union of every code, so checking `code` narrows. */
interface EsteiraErrorConstructor {
	/**
	 * Creates an EsteiraError. The message defaults to the library's message for the code.
	 * @param code - which failure it is
	 * @param details - what failed, typed by code
	 * @param message - overrides the default message
	 */
	new <C extends EsteiraErrorCode>(
		code: C,
		details: EsteiraErrorDetails[C],
		message?: string,
	): EsteiraError<C>;
	readonly prototype: EsteiraError;
}

// Named class expression so that constructor.name is "EsteiraError".
const EsteiraErrorImpl = class EsteiraError extends Error {
	override readonly name = "EsteiraError";
	readonly code: EsteiraErrorCode;
	readonly details: EsteiraErrorDetails[EsteiraErrorCode];
	constructor(
		code: EsteiraErrorCode,
		details: EsteiraErrorDetails[EsteiraErrorCode],
		message?: string,
	) {
		super(message ?? messageOf(code, details));
		this.code = code;
		this.details = Object.freeze({ ...details });
	}
};

/**
 * A failure of the library itself, discriminated by `code` (see the EsteiraError type).
 * @example
 * if (e instanceof EsteiraError && e.code === "snapshot-mismatch") console.log(e.details.reason);
 */
export const EsteiraError: EsteiraErrorConstructor =
	// Public type boundary: a class cannot declare a union instance type, so its constructor is typed as one
	// whose instances (and prototype, which instanceof narrows to) are the union of every code. That makes
	// `e instanceof EsteiraError && e.code === "timeout"` narrow `details` without a helper.
	EsteiraErrorImpl as unknown as EsteiraErrorConstructor;

const failures = new WeakMap<object, FailureInfo>();

const isObject = (value: unknown): value is object =>
	(typeof value === "object" && value !== null) || typeof value === "function";

/** @internal Records where an error made a run fail. The last call wins; primitives are ignored. */
export function markFailure(error: unknown, info: FailureInfo): void {
	if (isObject(error)) failures.set(error, info);
}

/**
 * Where and how a run failed: pipe, path, attempt and phase (and the last snapshot, with onSnapshot).
 * undefined for errors no run failed with, and for thrown primitives (throw "text").
 * @example
 * try {
 *   await checkout.run(input);
 * } catch (e) {
 *   const where = failureOf(e); // { pipe: "checkout", path: "payment:card/auth", attempt: 3, phase: "step" }
 * }
 */
export function failureOf(error: unknown): FailureInfo | undefined {
	return isObject(error) ? failures.get(error) : undefined;
}
