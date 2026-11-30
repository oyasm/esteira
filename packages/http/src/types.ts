/**
 * Names for the shapes of @esteira/core/durable that the root of that entry does not export (Engine, Command,
 * Reply, RunEvent, EventFilter), derived from the exported ones so this package follows them. Layer: http
 */
import type { createEngine, Transport } from "@esteira/core/durable";

/** A durable engine, as createEngine gives it. */
export type Engine = ReturnType<typeof createEngine>;
/** A command of the protocol of Transport.request. */
export type Command = Parameters<Transport["request"]>[0];
/** The reply to a command. */
export type Reply = Awaited<ReturnType<Transport["request"]>>;
/** A recorded event of a run, as Transport.subscribe delivers it. */
export type RunEvent = Parameters<Parameters<Transport["subscribe"]>[1]>[0];
/** Which live events to deliver: of one run, of one pipe, or all. */
export type EventFilter = Parameters<Transport["subscribe"]>[0];
