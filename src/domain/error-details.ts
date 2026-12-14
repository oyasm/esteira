/**
 * Details of an EsteiraError by code (and the reason/code unions they use), and the default message of
 * each code.
 * Layer: domain.
 */

import type { SchemaIssue } from "./schema";
import type { SnapshotData, WaitInfo } from "./snapshot";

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
	| "async-in-sync"
	| "invalid-needs";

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
	/**
	 * What kind of problem it is.
	 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
	 */
	readonly code:
		| "invalid_shape"
		| "invalid_name"
		| "reserved_name"
		| "duplicate_key"
		| "unknown_function"
		| "unknown_pipe"
		| "unknown_codec"
		| "unknown_retry_when"
		| "unknown_schema"
		| "invalid_path"
		| "invalid_expr"
		| "unknown_path"
		| "invalid_policy"
		| "mode_mismatch"
		| "opaque_node"
		| "invalid_registry"
		| "invalid_needs";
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
	/** A JSON spec that cannot be loaded by fromJSON. */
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
	/**
	 * A value did not match its Standard Schema: the input of a run (pipe(name, { input })), its output
	 * (pipe(name, { output })) or the payload of a signal (a wait whose validate is a schema).
	 */
	"invalid-value": {
		/** What was validated. */
		readonly at: "input" | "output" | "signal";
		/** The pipe for "input" and "output"; the path of the wait for "signal". */
		readonly path: string;
		/** What the schema reported, as it reported it. */
		readonly issues: readonly SchemaIssue[];
	};
	/**
	 * A node with `retry.until` used every attempt and its last output still did not satisfy `until`. Every
	 * attempt whose output was refused counted as a failed attempt (with the delays of the retry).
	 */
	unmet: {
		/** Path of the node. */
		readonly path: string;
		/** How many attempts ran (retry.times + 1). */
		readonly attempts: number;
	};
	/**
	 * A branch of a parallel group with settle did not run because a branch it needs (directly or through
	 * another branch) failed or was skipped: it ends "skipped" and enters the state as { ok: false, error }.
	 */
	dependency: {
		/** Path of the branch that did not run. */
		readonly path: string;
		/** The branches it needs directly that failed or were skipped, in the order of its needs. */
		readonly needs: readonly string[];
	};
	/**
	 * A durable engine (@esteira/core/durable) cannot apply a command to a run: there is no such run or wait
	 * ("missing"), another worker wrote the run first ("revision": the compare-and-set of the store lost), or
	 * the status of the run does not accept the command ("status").
	 */
	conflict: {
		/** Why the command does not apply. */
		readonly reason: "missing" | "revision" | "status";
		/** The run ("" when a signal named only a token nobody waits on). */
		readonly runId: string;
		/** For "missing" by token: the token of the signal. */
		readonly token?: string;
		/** For "status": the status the run has. */
		readonly status?: string;
	};
}

/**
 * The code of an EsteiraError: which failure of the library it is.
 * @remarks open union: it may gain members in a minor version of 1.x; a switch over it needs a default.
 */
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
	"invalid-value": (d) => {
		const what =
			d.at === "signal"
				? `the signal for "${d.path}"`
				: `the ${d.at} of "${d.path}"`;
		const first = d.issues[0];
		const where =
			first?.path && first.path.length > 0
				? ` at ${first.path.map((p) => String(typeof p === "object" ? p.key : p)).join(".")}`
				: "";
		return `esteira: ${what} does not match its schema${first ? `: ${first.message}${where}` : ""}`;
	},
	unmet: (d) =>
		`esteira: "${d.path}" did not satisfy retry.until after ${d.attempts} attempt${d.attempts === 1 ? "" : "s"}`,
	dependency: (d) =>
		`esteira: "${d.path}" did not run because ${d.needs.map((n) => `"${n}"`).join(", ")} did not complete`,
	conflict: (d) =>
		d.reason === "missing"
			? `esteira: no run ${d.token === undefined ? `"${d.runId}"` : `waits on token "${d.token}"`}`
			: d.reason === "revision"
				? `esteira: run "${d.runId}" was written by another worker first`
				: `esteira: run "${d.runId}" is ${d.status}, which does not accept this command`,
};

/** @internal The default message of an EsteiraError code. */
export function messageOf<C extends EsteiraErrorCode>(
	code: C,
	details: EsteiraErrorDetails[C],
): string {
	const format: (details: EsteiraErrorDetails[C]) => string = MESSAGES[code];
	return format(details);
}
