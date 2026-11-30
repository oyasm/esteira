/**
 * The pull loop of the live hooks: run a read now and again after every live event of the run, never two at
 * once, and drop what arrives after the stop. Layer: dashboard
 */
import { listenRun } from "./live-hub";
import type { Reply, Transport } from "./types";

/**
 * Calls pull() now and after every event of runId (events that arrive while it runs fold into one more call).
 * pull gets alive(), false once the loop is stopped, so a late answer can be dropped. The events come from the
 * shared stream of the transport (live-hub). Returns the stop function.
 */
export function startLivePull(
	transport: Transport,
	runId: string,
	pull: (alive: () => boolean) => Promise<void>,
): () => void {
	let alive = true;
	let running = false;
	let dirty = false;
	const isAlive = () => alive;
	async function drain(): Promise<void> {
		if (running) {
			dirty = true;
			return;
		}
		running = true;
		try {
			do {
				dirty = false;
				await pull(isAlive);
			} while (dirty && alive);
		} finally {
			running = false;
		}
	}
	const unsubscribe = listenRun(transport, runId, () => void drain());
	void drain();
	return () => {
		alive = false;
		unsubscribe();
	};
}

/** The message of an error reply; undefined for any other reply. */
export function replyError(reply: Reply): string | undefined {
	return reply.type === "error" ? reply.error.message : undefined;
}
