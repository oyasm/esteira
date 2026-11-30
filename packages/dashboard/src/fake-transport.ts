/**
 * A scripted Transport for tests: a fixed list of runs it pages and filters, replies to get, and a way to push
 * live events. Layer: dashboard (tests only)
 */
import type { RunEvent, RunRecord, Transport } from "./types";

/** A fake Transport plus the handles a test uses to drive it. */
export interface FakeTransport extends Transport {
	/** Sets the runs the store holds. */
	runs: RunRecord[];
	/** Delivers an event to the subscribers whose filter matches. */
	emit(event: RunEvent): void;
	/** The commands received, in order. */
	commands: Parameters<Transport["request"]>[0][];
}

/** Builds a run record with the fields a list shows; the rest default. */
export function record(
	runId: string,
	pipe: string,
	status: RunRecord["status"],
	updatedAt = 1,
): RunRecord {
	return {
		runId,
		pipe,
		version: "v",
		status,
		input: null,
		waits: [],
		revision: 0,
		createdAt: 0,
		updatedAt,
	};
}

/** A transport over `runs`: list pages by an index cursor, get finds by id, anything else is an error. */
export function fakeTransport(runs: RunRecord[]): FakeTransport {
	const listeners = new Set<{
		runId?: string;
		pipe?: string;
		on(e: RunEvent): void;
	}>();
	const fake: FakeTransport = {
		runs,
		commands: [],
		async request(command) {
			fake.commands.push(command);
			if (command.type === "get")
				return {
					type: "run",
					run: fake.runs.find((r) => r.runId === command.runId),
				};
			if (command.type !== "list")
				return {
					type: "error",
					error: { name: "Unsupported", message: command.type },
				};
			const { pipe, status, cursor, limit = 25 } = command.query ?? {};
			const all = fake.runs.filter(
				(r) => (!pipe || r.pipe === pipe) && (!status || r.status === status),
			);
			const from = cursor ? Number(cursor) : 0;
			const page = all.slice(from, from + limit);
			const next = from + limit;
			return {
				type: "runs",
				runs: page,
				cursor: next < all.length ? String(next) : undefined,
			};
		},
		subscribe(filter, on) {
			const entry = { ...filter, on };
			listeners.add(entry);
			return () => listeners.delete(entry);
		},
		emit(event) {
			for (const l of listeners)
				if (
					(!l.runId || l.runId === event.runId) &&
					(!l.pipe || ("pipe" in event && event.pipe === l.pipe))
				)
					l.on(event);
		},
	};
	return fake;
}
