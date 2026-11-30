/**
 * Errors raised by Esteira itself, and the failure information of an error that made a run fail.
 * Every failure of the library is one class, EsteiraError, discriminated by `code` with details typed by
 * code. Errors from steps rise unwrapped, so instanceof keeps working; where a failure happened is kept
 * aside, in a WeakMap, and read with failureOf(error). The error object itself is never touched.
 * Layer: domain.
 */

import type { SnapshotData, WaitInfo } from "./snapshot";

/** Where a failure started. */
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
	| "abort";

/** Where and how a run failed, from failureOf(error). */
export interface FailureInfo {
	/** Name of the pipe whose run failed. */
	readonly pipe: string;
	/** Full path of the node where the failure started. */
	readonly path: string;
	/** Attempt of that node (1 without retry). */
	readonly attempt: number;
	/** What was running when the failure started: the step, a from, a choice, the snapshot hook, or an abort. */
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

/** Why a pipe declaration was rejected (EsteiraError "declaration", in details.code). */
export type DeclarationCode =
	| "invalid-pipe-name"
	| "empty-pipe"
	| "invalid-name"
	| "reserved-name"
	| "duplicate-name"
	| "stage-keys"
	| "invalid-node"
	| "invalid-option"
	| "empty-cases"
	| "otherwise-conflict"
	| "sync-timeout"
	| "sync-delay"
	| "sync-concurrency"
	| "async-in-sync";

/**
 * Why a snapshot cannot be resumed (EsteiraError "snapshot-mismatch", in details.reason): it is malformed
 * ("shape"), belongs to another pipe ("pipe"), the structure of the pipe changed ("version"), it names
 * a path the pipe does not have ("path"), the list of a map it stopped in has another length now ("items"),
 * or resume got a signal for a path or token that is not waiting in it ("signal").
 */
export type SnapshotMismatchReason =
	| "shape"
	| "pipe"
	| "version"
	| "path"
	| "items"
	| "signal";

/** Why something async reached a sync pipe (EsteiraError "sync-violation", in details.reason). */
export type SyncViolationReason = "promise" | "timeout" | "async-node";

/** One problem found in a JSON spec. */
export interface SpecIssue {
	/** What kind of problem it is. */
	readonly code:
		| "invalid_shape"
		| "invalid_name"
		| "reserved_name"
		| "duplicate_key"
		| "unknown_function"
		| "unknown_pipe"
		| "unknown_codec"
		| "unknown_retry_when"
		| "invalid_path"
		| "invalid_expr"
		| "unknown_path"
		| "invalid_policy"
		| "mode_mismatch"
		| "opaque_node"
		| "invalid_registry";
	/** JSON Pointer (RFC 6901) into the spec: "/stages/3/payment/cases/card/use". */
	readonly pointer: string;
	/** Esteira path of the node, when there is one: "payment:card". */
	readonly path?: string;
	/** A readable description of the problem. */
	readonly message: string;
}

/** The details of an EsteiraError, by code. */
export interface EsteiraErrorDetails {
	/** A step did not finish within its timeout; its ctx.signal is aborted with this error as reason. */
	timeout: {
		/** Path of the step that timed out. */
		readonly path: string;
		/** The timeout of the step, in ms. */
		readonly timeout: number;
	};
	/** A strategy selector returned a key with no case, and the strategy has no otherwise. */
	"unmatched-case": {
		/** Path of the strategy. */
		readonly path: string;
		/** The key the selector returned. */
		readonly key: string;
	};
	/**
	 * Something async reached a sync pipe: a step, from, selector, predicate or snapshot hook returned a
	 * thenable ("promise"), a node has a timeout ("timeout"), or a node is async ("async-node").
	 */
	"sync-violation": {
		/** Path of the offending node. */
		readonly path: string;
		/** What was async. */
		readonly reason: SyncViolationReason;
	};
	/** A pipe declaration that cannot run, thrown where the pipe is declared. */
	declaration: {
		/** Why the declaration was rejected. */
		readonly code: DeclarationCode;
		/** The pipe being declared ("" when unknown). */
		readonly pipe: string;
		/** Path of the offending node or name ("" when unknown). */
		readonly path: string;
	};
	/** A JSON spec that cannot be loaded by pipe.fromJSON. */
	"invalid-spec": {
		/** Every problem found, in spec order. */
		readonly issues: readonly SpecIssue[];
		/** Name of the spec ("?" when unknown). */
		readonly pipe: string;
	};
	/** A snapshot that this pipe cannot resume. */
	"snapshot-mismatch": {
		/** Why it cannot be resumed. */
		readonly reason: SnapshotMismatchReason;
		/** For "pipe" and "version": the pipe name or version the pipe expects; for "items": the length in the snapshot. */
		readonly expected?: string;
		/** For "pipe" and "version": what the snapshot has; for "items": the length of the list now. */
		readonly actual?: string;
		/**
		 * For "path" (and "shape" of a state entry): the offending path; for "items": the path of the map; for
		 * "signal": the path or token the signal was given for.
		 */
		readonly path?: string;
	};
	/**
	 * run() or resume() reached a wait without its signal: the run stopped after everything that did not depend
	 * on it ended. Resume it with pipe.resume(details.snapshot, { signals }); pipe.start() gives the same as
	 * an outcome instead of a rejection.
	 */
	suspended: {
		/** The snapshot to resume from, with the waits in snapshot.suspended (built even without onSnapshot). */
		readonly snapshot: SnapshotData;
		/** The waits the run stopped at, in the order they suspended. */
		readonly waits: readonly WaitInfo[];
	};
}

/** The code of an EsteiraError: which failure of the library it is. */
export type EsteiraErrorCode = keyof EsteiraErrorDetails;

const VIOLATIONS: Record<SyncViolationReason, string> = {
	promise: "returned a promise in a sync pipe",
	timeout: "has a timeout, which a sync pipe does not support",
	"async-node": "is async and cannot run in a sync pipe",
};

const MESSAGES: {
	readonly [C in EsteiraErrorCode]: (details: EsteiraErrorDetails[C]) => string;
} = {
	timeout: (d) => `Step "${d.path}" timed out after ${d.timeout}ms`,
	"unmatched-case": (d) =>
		`Strategy "${d.path}" has no case "${d.key}" and no otherwise`,
	"sync-violation": (d) => `Node "${d.path}" ${VIOLATIONS[d.reason]}`,
	declaration: (d) => `esteira: invalid declaration (${d.code})`,
	"invalid-spec": (d) => {
		const first = d.issues[0];
		const where = first
			? `${first.message} at ${first.pointer || "/"}${first.path ? ` (${first.path})` : ""}`
			: "no issue";
		const more =
			d.issues.length > 1 ? ` (and ${d.issues.length - 1} more)` : "";
		return `Invalid pipe spec "${d.pipe}": ${where}${more}`;
	},
	"snapshot-mismatch": (d) =>
		`esteira: snapshot cannot be resumed (${d.reason})`,
	suspended: (d) =>
		`esteira: the run is suspended, waiting at ${d.waits.map((w) => `"${w.path}"`).join(", ")}`,
};

function messageOf<C extends EsteiraErrorCode>(
	code: C,
	details: EsteiraErrorDetails[C],
): string {
	const format: (details: EsteiraErrorDetails[C]) => string = MESSAGES[code];
	return format(details);
}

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
 * - "invalid-spec": pipe.fromJSON got a spec it cannot load (`details.issues`);
 * - "snapshot-mismatch": resume got a snapshot this pipe cannot resume (`details.reason`);
 * - "suspended": the run reached a wait without its signal (`details.snapshot`, `details.waits`).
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
