/**
 * @esteira/core/durable: runs that survive a restart. createEngine runs pipes over ports the host implements
 * (RunStore, EventStore, Scheduler) and drives them by commands (start, signal, retry, cancel), in process or
 * through a Transport. The library ships no database, queue or timer: only the ports and the engine over them.
 * Engine, Trigger, Command and Reply are reachable from the exported names (ReturnType<typeof createEngine>,
 * Parameters<Transport["request"]>[0]...). Layer: durable.
 */
export { createEngine } from "./engine";
export type {
	EventStore,
	RunRecord,
	RunStore,
	Scheduler,
	Transport,
} from "./ports";
