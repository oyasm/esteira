/**
 * The signals of resume: each key names a wait the snapshot is waiting on, by path or by token, and is
 * resolved to the path of that wait. A key that names nothing waiting is EsteiraError "snapshot-mismatch"
 * with reason "signal".
 *
 * Layer: persist
 */
import { EsteiraError } from "../domain/errors";
import type { SnapshotData, SuspendedWait } from "../domain/snapshot";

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
