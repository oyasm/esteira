/**
 * engine.handle: applies a Command (protocol.ts) to an engine and gives its Reply, turning a failure into a
 * reply of type "error" with plain data. The server side of a Transport. Layer: durable.
 */
import type { AnyPipe } from "../types";
import type { Engine } from "./engine";
import type { Command, Reply } from "./protocol";
import { detailsOf, errorInfo } from "./record";

/** Applies command to engine; never rejects. */
export async function handleCommand(
	engine: Engine,
	pipes: Readonly<Record<string, AnyPipe>>,
	command: Command,
): Promise<Reply> {
	try {
		return await apply(engine, pipes, command);
	} catch (error) {
		const details = detailsOf(error);
		return {
			type: "error",
			error:
				details === undefined
					? errorInfo(error)
					: { ...errorInfo(error), details },
		};
	}
}

async function apply(
	engine: Engine,
	pipes: Readonly<Record<string, AnyPipe>>,
	command: Command,
): Promise<Reply> {
	switch (command.type) {
		case "start":
			return {
				type: "run",
				run: await engine.start(command.pipe, command.input, {
					runId: command.runId,
					idempotencyKey: command.idempotencyKey,
				}),
			};
		case "signal":
			return {
				type: "run",
				run: await engine.signal(command, command.payload),
			};
		case "retry":
			return { type: "run", run: await engine.retry(command.runId) };
		case "cancel":
			return { type: "run", run: await engine.cancel(command.runId) };
		case "get":
			return { type: "run", run: await engine.get(command.runId) };
		case "list":
			return { type: "runs", ...(await engine.list(command.query)) };
		case "history":
			return {
				type: "events",
				events: await engine.history(command.runId, command.after),
			};
		case "describe":
			return {
				type: "description",
				description: pipeNamed(pipes, command.pipe).describe(),
			};
		case "spec":
			return { type: "spec", spec: pipeNamed(pipes, command.pipe).toJSON() };
	}
}

/** The pipe of the engine with this name. @throws TypeError when there is none. */
export function pipeNamed(
	pipes: Readonly<Record<string, AnyPipe>>,
	name: string,
): AnyPipe {
	const pipe = Object.hasOwn(pipes, name) ? pipes[name] : undefined;
	if (!pipe) throw new TypeError(`esteira: the engine has no pipe "${name}"`);
	return pipe;
}
