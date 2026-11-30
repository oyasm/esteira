/**
 * In-memory reference implementations of the RunStore and EventStore ports, for tests and local development.
 * They keep nothing past the process and scan linearly: do NOT use them in production.
 * Layer: testing.
 */
import type {
	EventStore,
	RunEvent,
	RunPage,
	RunQuery,
	RunRecord,
	RunStore,
} from "../durable/ports";

const DEFAULT_PAGE = 50;

/** The cursor is the offset into the filtered list, wrapped so that callers treat it as opaque. */
const encodeCursor = (offset: number): string => btoa(`o:${offset}`);

function decodeCursor(cursor: string | undefined): number {
	if (cursor === undefined) return 0;
	const offset = Number(atob(cursor).slice(2));
	return Number.isInteger(offset) && offset >= 0 ? offset : 0;
}

/**
 * A RunStore that lives in memory, for tests and development (never production: nothing survives the
 * process). It honours the whole port: `create` is atomic over runId and idempotencyKey (the key is unique in
 * the whole store) and gives the existing run back; `update` is a compare-and-set; `findWait` only sees
 * "suspended" runs; `list` is in creation order with an opaque cursor. Records go in and out as copies
 * (structuredClone), so the engine never shares a reference with the store.
 * @example
 * const engine = createEngine({ pipes, store: memoryStore() });
 * @see runStoreContract to check your own store against the same rules.
 */
export function memoryStore(): RunStore {
	const runs = new Map<string, RunRecord>();
	return {
		async create(record) {
			await undefined;
			const existing =
				runs.get(record.runId) ??
				(record.idempotencyKey === undefined
					? undefined
					: [...runs.values()].find(
							(r) => r.idempotencyKey === record.idempotencyKey,
						));
			if (existing)
				return { created: false, record: structuredClone(existing) };
			runs.set(record.runId, structuredClone(record));
			return { created: true, record: structuredClone(record) };
		},
		async get(runId) {
			await undefined;
			const found = runs.get(runId);
			return found && structuredClone(found);
		},
		async update(record, expectedRevision) {
			await undefined;
			if (runs.get(record.runId)?.revision !== expectedRevision) return false;
			runs.set(record.runId, structuredClone(record));
			return true;
		},
		async findWait(token) {
			await undefined;
			const found = [...runs.values()].find(
				(r) =>
					r.status === "suspended" && r.waits.some((w) => w.token === token),
			);
			return found && structuredClone(found);
		},
		async list(query) {
			await undefined;
			return pageOf([...runs.values()], query);
		},
	};
}

function pageOf(all: RunRecord[], query: RunQuery): RunPage {
	const matching = all.filter(
		(r) =>
			(query.pipe === undefined || r.pipe === query.pipe) &&
			(query.status === undefined || r.status === query.status),
	);
	const from = decodeCursor(query.cursor);
	const size = query.limit ?? DEFAULT_PAGE;
	const runs = matching.slice(from, from + size).map((r) => structuredClone(r));
	return from + size < matching.length
		? { runs, cursor: encodeCursor(from + size) }
		: { runs };
}

/**
 * An EventStore that lives in memory, for tests and development (never production). `read(runId, after)`
 * skips the first `after` events; events are copied in and out.
 * @example
 * const events = memoryEvents();
 * const engine = createEngine({ pipes, store: memoryStore(), events });
 * const history = await engine.history(run.runId);
 */
export function memoryEvents(): EventStore {
	const byRun = new Map<string, RunEvent[]>();
	return {
		async append(runId, events) {
			await undefined;
			byRun.set(runId, [
				...(byRun.get(runId) ?? []),
				...structuredClone(events),
			]);
		},
		async read(runId, after = 0) {
			await undefined;
			return structuredClone((byRun.get(runId) ?? []).slice(after));
		},
	};
}
