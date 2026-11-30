/**
 * The signals of resume: each key names a wait the snapshot is waiting on, by path or by token, and is
 * resolved to the path of that wait. A key that names nothing waiting is EsteiraError "snapshot-mismatch"
 * with reason "signal". Then every payload goes through the validate of its wait, all of them before any
 * step runs: what a validate throws refuses the signals (the error rises as it is, marked phase "signal"),
 * so a refused signal changes nothing and the snapshot stays valid.
 *
 * Layer: persist
 */
import { EsteiraError, markFailure } from "../domain/errors";
import type { CompiledPipe } from "../domain/node";
import { normalizePath } from "../domain/path";
import type { SnapshotData, SuspendedWait } from "../domain/snapshot";
import { chain, isThenable, type Maybe } from "../exec/util";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The waits of a snapshot by path, or undefined when it has none. */
export function waitingOf(
	data: SnapshotData,
): ReadonlyMap<string, SuspendedWait> | undefined {
	const suspended = data.suspended;
	if (suspended === undefined) return undefined;
	const waiting = new Map(Object.entries(suspended));
	return waiting.size > 0 ? waiting : undefined;
}

/** The path of the wait a signal key names: the path itself, or the path of the wait with that token. */
function pathOf(data: SnapshotData, key: string): string | undefined {
	const suspended = data.suspended ?? {};
	if (Object.hasOwn(suspended, key)) return key;
	return Object.keys(suspended).find((path) => suspended[path]?.token === key);
}

/**
 * The payload of each signal by the path of its wait, or undefined without signals.
 * @throws TypeError when signals is not an object; EsteiraError "snapshot-mismatch" (reason "signal") for a
 * key that is neither the path nor the token of a wait of the snapshot.
 */
export function signalsOf(
	data: SnapshotData,
	signals: unknown,
): ReadonlyMap<string, unknown> | undefined {
	if (signals === undefined) return undefined;
	if (!isRecord(signals))
		throw new TypeError(
			"esteira: signals must be an object { [pathOrToken]: payload }",
		);
	const out = new Map<string, unknown>();
	for (const [key, payload] of Object.entries(signals)) {
		const path = pathOf(data, key);
		if (path === undefined)
			throw new EsteiraError(
				"snapshot-mismatch",
				{ reason: "signal", path: key },
				`esteira: no wait of the snapshot has the path or token "${key}"`,
			);
		out.set(path, payload);
	}
	return out.size > 0 ? out : undefined;
}

/** Payloads by path. */
export type Signals = ReadonlyMap<string, unknown>;

/**
 * Signals admitted ahead of resume (admitAhead), by the object later given as options.signals: resume takes
 * them from here instead of validating the payloads again. Weak, so an entry never resumed costs nothing.
 */
const admitted = new WeakMap<object, Signals>();

/** The validate of the wait at path (a map item's path is looked up by its template), if any. */
function validateOf(pipe: CompiledPipe, path: string) {
	const node = pipe.byPath.get(normalizePath(path));
	return node?.kind === "wait" ? node.validate : undefined;
}

/** Marks error as a signal refused at path and gives it back, to be thrown. */
function refused(pipe: CompiledPipe, path: string, error: unknown): unknown {
	markFailure(error, { pipe: pipe.name, path, attempt: 1, phase: "signal" });
	return error;
}

/** The payload through the validate of its wait; a sync pipe refuses a validate that returns a promise. */
function validateOne(
	pipe: CompiledPipe,
	path: string,
	payload: unknown,
): Maybe<unknown> {
	const validate = validateOf(pipe, path);
	if (!validate) return payload;
	let value: unknown;
	try {
		value = validate(payload);
	} catch (error) {
		throw refused(pipe, path, error);
	}
	if (!isThenable(value)) return value;
	const settled = Promise.resolve(value);
	if (pipe.mode === "sync") {
		settled.then(undefined, () => undefined); // never awaited: its rejection is not the error
		const violation = new EsteiraError("sync-violation", {
			path,
			reason: "promise",
		});
		throw refused(pipe, path, violation);
	}
	return settled.then(undefined, (error: unknown) => {
		throw refused(pipe, path, error);
	});
}

/** Validates the payloads from index on, one at a time, into out. */
function admitFrom(
	pipe: CompiledPipe,
	entries: readonly (readonly [string, unknown])[],
	index: number,
	out: Map<string, unknown>,
): Maybe<Signals> {
	const entry = entries[index];
	if (!entry) return out;
	const [path, payload] = entry;
	return chain(validateOne(pipe, path, payload), (value) => {
		out.set(path, value);
		return admitFrom(pipe, entries, index + 1, out);
	});
}

/**
 * Every payload through the validate of its wait, in the order given, before any step runs: the outputs of
 * the waits by path. The first validate that throws (or rejects) refuses them all with its own error, marked
 * phase "signal" at the path of its wait. Sync for a sync pipe, a promise when a validate returns one.
 */
export function admitSignals(
	pipe: CompiledPipe,
	signals: Signals,
): Maybe<Signals> {
	return admitFrom(pipe, [...signals], 0, new Map());
}

/**
 * Admits signals (by path) ahead of resume, as admitSignals does, and keeps the result for raw, the object
 * that will be resume's options.signals, so that resume does not validate them again: what the durable
 * engine does before it claims a run, so that a refused signal writes nothing.
 */
export function admitAhead(
	pipe: CompiledPipe,
	raw: object,
	signals: Signals,
): Maybe<void> {
	return chain(admitSignals(pipe, signals), (outputs) => {
		admitted.set(raw, outputs);
	});
}

/** The outputs admitAhead kept for raw (once: taking them forgets them), or undefined. */
export function takeAdmitted(raw: unknown): Signals | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const outputs = admitted.get(raw);
	admitted.delete(raw);
	return outputs;
}
