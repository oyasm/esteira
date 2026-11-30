import { afterAll, describe, expect, test } from "bun:test";
import { pipe } from "@esteira/core";
import {
	createEngine,
	type EventStore,
	type RunStore,
} from "@esteira/core/durable";
import { fetchHandler, httpTransport } from "./index";
import type { Command, RunEvent } from "./types";

// Minimal fakes of the ports; every record crosses them as JSON.
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function fakeStore(): RunStore {
	const runs = new Map<string, Awaited<ReturnType<RunStore["get"]>> & object>();
	return {
		async create(record) {
			const existing = runs.get(record.runId);
			if (existing) return { created: false, record: copy(existing) };
			runs.set(record.runId, copy(record));
			return { created: true, record: copy(record) };
		},
		async get(runId) {
			const found = runs.get(runId);
			return found && copy(found);
		},
		async update(record, expected) {
			if (runs.get(record.runId)?.revision !== expected) return false;
			runs.set(record.runId, copy(record));
			return true;
		},
		async findWait(token) {
			const found = [...runs.values()].find(
				(r) =>
					r.status === "suspended" && r.waits.some((w) => w.token === token),
			);
			return found && copy(found);
		},
		async list({ pipe: name, limit = 50 }) {
			const all = [...runs.values()].filter((r) => !name || r.pipe === name);
			return { runs: all.slice(0, limit).map(copy) };
		},
	};
}

function fakeEvents(): EventStore {
	const byRun = new Map<string, RunEvent[]>();
	return {
		async append(runId, events) {
			byRun.set(runId, [...(byRun.get(runId) ?? []), ...copy(events)]);
		},
		async read(runId, after = 0) {
			return copy((byRun.get(runId) ?? []).slice(after));
		},
	};
}

const simple = pipe<number, number>("simple")({ double: (s) => s.input * 2 });
const approval = pipe<{ id: string }, string>("approval")(
	{
		ask: {
			wait: {
				validate: (raw) => {
					// A TypeError, to show a refused signal is 422 whatever its class.
					if (typeof raw !== "object" || raw === null)
						throw new TypeError("not an answer");
					return raw as { ok: boolean };
				},
			},
		},
	},
	{ done: (s) => (s.ask.ok ? "yes" : "no") },
);

const engine = createEngine({
	pipes: { simple, approval },
	store: fakeStore(),
	events: fakeEvents(),
});
const server = Bun.serve({
	port: 0,
	fetch: fetchHandler(engine, {
		basePath: "/esteira",
		maxBodyBytes: 2000,
		heartbeatMs: 30,
	}),
});
afterAll(() => server.stop(true));
const base = `http://localhost:${server.port}/esteira`;
const transport = httpTransport(base);

const post = (body: string) =>
	fetch(`${base}/commands`, { method: "POST", body });

async function until(check: () => boolean, ms = 3000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("timeout waiting");
		await Bun.sleep(10);
	}
}

describe("fetchHandler + httpTransport", () => {
	test("start, get, list, history and signal go through the wire", async () => {
		const started = await transport.request({
			type: "start",
			pipe: "simple",
			input: 4,
			runId: "a",
		});
		expect(started).toMatchObject({
			type: "run",
			run: { runId: "a", status: "ok", output: 8 },
		});
		expect(await transport.request({ type: "get", runId: "a" })).toEqual(
			started,
		);
		const list = await transport.request({
			type: "list",
			query: { pipe: "simple" },
		});
		expect(list).toMatchObject({ type: "runs", runs: [{ runId: "a" }] });
		const history = await transport.request({ type: "history", runId: "a" });
		expect(history.type === "events" && history.events.length).toBeGreaterThan(
			0,
		);

		const waiting = await transport.request({
			type: "start",
			pipe: "approval",
			input: { id: "x" },
			runId: "b",
		});
		const token =
			waiting.type === "run" ? waiting.run?.waits[0]?.token : undefined;
		expect(token).toBeString();
		const done = await transport.request({
			type: "signal",
			token: token ?? "",
			payload: { ok: true },
		});
		expect(done).toMatchObject({
			type: "run",
			run: { status: "ok", output: "yes" },
		});
	});

	test("maps error replies to statuses", async () => {
		const status = async (command: Command) =>
			(await post(JSON.stringify(command))).status;
		expect(
			await status({ type: "signal", runId: "nope", path: "ask", payload: 1 }),
		).toBe(404);
		expect(
			await status({ type: "signal", runId: "a", path: "ask", payload: 1 }),
		).toBe(409);
		expect(await status({ type: "start", pipe: "unknown", input: 1 })).toBe(
			400,
		);
		const reply = await transport.request({
			type: "start",
			pipe: "unknown",
			input: 1,
		});
		expect(reply.type).toBe("error");
		expect(JSON.stringify(reply)).not.toContain("    at ");

		const waiting = await transport.request({
			type: "start",
			pipe: "approval",
			input: { id: "y" },
			runId: "c",
		});
		expect(waiting.type).toBe("run");
		const mismatch = await post(
			JSON.stringify({ type: "signal", runId: "c", path: "other", payload: 1 }),
		);
		expect(mismatch.status).toBe(422);

		const refused = await post(
			JSON.stringify({ type: "signal", runId: "c", path: "ask", payload: 1 }),
		);
		expect(refused.status).toBe(422);
		expect(await refused.json()).toMatchObject({
			type: "error",
			error: {
				name: "TypeError",
				message: "not an answer",
				details: { phase: "signal", path: "ask" },
			},
		});
		expect(await transport.request({ type: "get", runId: "c" })).toMatchObject({
			type: "run",
			run: {
				status: "suspended",
				revision: waiting.type === "run" ? waiting.run?.revision : -1,
			},
		});
	});

	test("bad bodies are 400, big ones 413, other routes 404 and 405", async () => {
		expect((await post("{not json")).status).toBe(400);
		expect((await post(JSON.stringify({ type: "explode" }))).status).toBe(400);
		expect(
			(
				await post(
					JSON.stringify({
						type: "start",
						pipe: "simple",
						input: "x".repeat(5000),
					}),
				)
			).status,
		).toBe(413);
		expect((await fetch(`${base}/commands`)).status).toBe(405);
		expect((await fetch(`${base}/nowhere`)).status).toBe(404);
	});

	test("subscribe streams the events of a run and stops on unsubscribe", async () => {
		const seen: RunEvent[] = [];
		const stop = transport.subscribe({ runId: "s1" }, (e) => seen.push(e));
		await Bun.sleep(50);
		await engine.start("simple", 1, { runId: "s1" });
		await engine.start("simple", 1, { runId: "other" });
		await until(() => seen.some((e) => e.type === "run:end"));
		expect(seen.every((e) => e.runId === "s1")).toBe(true);
		stop();
		const count = seen.length;
		await engine.start("simple", 2, { runId: "s1b" });
		await Bun.sleep(50);
		expect(seen.length).toBe(count);
	});

	test("the SSE stream sends heartbeats and closes when the request aborts", async () => {
		const abort = new AbortController();
		const response = await fetch(`${base}/events`, { signal: abort.signal });
		expect(response.headers.get("content-type")).toBe("text/event-stream");
		const reader = response.body?.getReader();
		const decoder = new TextDecoder();
		let text = "";
		while (text.split("heartbeat").length < 3) {
			const chunk = await reader?.read();
			text += decoder.decode(chunk?.value);
		}
		abort.abort();
		await expect(reader?.read()).rejects.toThrow();
	});

	test("subscribe reconnects when the connection drops", async () => {
		let calls = 0;
		const flaky = httpTransport(base, {
			backoff: { initialMs: 5, maxMs: 20 },
			fetch: (input, init) => {
				calls++;
				if (calls === 1) return Promise.reject(new Error("down"));
				return fetch(input, init);
			},
		});
		const seen: RunEvent[] = [];
		const stop = flaky.subscribe({ runId: "r2" }, (e) => seen.push(e));
		await until(() => calls >= 2);
		await Bun.sleep(50);
		await engine.start("simple", 3, { runId: "r2" });
		await until(() => seen.some((e) => e.type === "run:end"));
		stop();
	});

	test("headers reach the server, and a network failure is an error reply", async () => {
		const seen: { auth?: string | null } = {};
		const spy = httpTransport(base, {
			headers: { authorization: "Bearer t" },
			fetch: (input, init) => {
				seen.auth = new Headers(init?.headers).get("authorization");
				return fetch(input, init);
			},
		});
		await spy.request({ type: "get", runId: "a" });
		expect(seen.auth).toBe("Bearer t");
		const down = httpTransport("http://localhost:1");
		expect(await down.request({ type: "get", runId: "a" })).toMatchObject({
			type: "error",
			error: { name: "FetchError" },
		});
	});
});

describe("statusOf through fetchHandler", () => {
	test("a migration that throws a TypeError is 422 with details { phase: snapshot }, not 400", async () => {
		const store = fakeStore();
		const ask = { wait: {} };
		const v1 = pipe<string, unknown>("flow", { version: "1" })({ ask });
		const v2 = pipe<string, unknown>("flow", {
			version: "2",
			migrate: {
				"1": () => {
					throw new TypeError("cannot migrate");
				},
			},
		})({ ask });
		const run = await createEngine({ pipes: { flow: v1 }, store }).start(
			"flow",
			"x",
			{ runId: "m" },
		);
		const handler = fetchHandler(createEngine({ pipes: { flow: v2 }, store }));
		const send = (command: Command) =>
			handler(
				new Request("http://test/commands", {
					method: "POST",
					body: JSON.stringify(command),
				}),
			);
		for (const command of [
			{ type: "signal", runId: "m", path: "ask", payload: 1 },
			{ type: "cancel", runId: "m" },
		] satisfies Command[]) {
			const response = await send(command);
			expect(response.status).toBe(422);
			expect(await response.json()).toEqual({
				type: "error",
				error: {
					name: "TypeError",
					message: "cannot migrate",
					details: { phase: "snapshot" },
				},
			});
		}
		expect(await store.get("m")).toEqual(run);
	});
});
