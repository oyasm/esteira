/**
 * The engine host of the example app: an in-memory engine that accepts pipes registered after it was created.
 * createEngine takes a fixed map of pipes, so registering one builds a new engine over the same store and
 * events (runs and history survive) and the host exposes a single Engine that follows the current one. Layer: editor (example)
 */
import { createEngine } from "@esteira/core/durable";
import type { fromJSON } from "@esteira/core/spec";
import { memoryEvents, memoryStore } from "@esteira/core/testing";

type Engine = ReturnType<typeof createEngine>;
type Built = ReturnType<typeof fromJSON>;
type Listener = Parameters<Engine["subscribe"]>[1];

interface Watcher {
	readonly filter: Parameters<Engine["subscribe"]>[0];
	readonly listener: Listener;
	readonly stops: Set<() => void>;
}

/** What createHost gives: the Engine to serve and the way to add a pipe to it. */
export interface Host {
	/** An Engine that always delegates to the newest generation; its subscriptions follow the swaps. */
	readonly engine: Engine;
	/** Registers (or replaces, by name) a pipe: new runs use it; a suspended run of an older version is refused with a snapshot mismatch when signaled. */
	register(built: Built): void;
}

/** An in-memory host with no pipes yet. */
export function createHost(): Host {
	const store = memoryStore();
	const events = memoryEvents();
	const pipes: Record<string, Built> = {};
	const watchers = new Set<Watcher>();
	const build = () => createEngine({ pipes: { ...pipes }, store, events });
	let current = build();

	const attach = (engine: Engine, watcher: Watcher) =>
		watcher.stops.add(engine.subscribe(watcher.filter, watcher.listener));

	const engine: Engine = {
		start: (name, input, options) => current.start(name, input, options),
		signal: (target, payload) => current.signal(target, payload),
		retry: (runId) => current.retry(runId),
		cancel: (runId) => current.cancel(runId),
		fire: (job) => current.fire(job),
		get: (runId) => current.get(runId),
		list: (query) => current.list(query),
		history: (runId, after) => current.history(runId, after),
		connect: (trigger) => current.connect(trigger),
		handle: (command) => current.handle(command),
		// Older generations keep their subscriptions: a run they still execute keeps publishing to them.
		subscribe(filter, listener) {
			const watcher: Watcher = { filter, listener, stops: new Set() };
			watchers.add(watcher);
			attach(current, watcher);
			return () => {
				watchers.delete(watcher);
				for (const stop of watcher.stops) stop();
			};
		},
	};

	return {
		engine,
		register(built) {
			pipes[built.name] = built;
			current = build();
			for (const watcher of watchers) attach(current, watcher);
		},
	};
}
