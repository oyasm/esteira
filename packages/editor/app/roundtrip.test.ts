/**
 * The roteiro of the example app, end to end over HTTP: register a spec with a wait (POST /api/pipes), start it
 * with httpTransport, see it suspended, refuse an invalid answer (422, still suspended), send a valid one and
 * see the run end with the wait in its history. Layer: editor (example)
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PipeSpec } from "@esteira/core/spec";
import { httpTransport } from "@esteira/http";
import { createApi } from "./api";

const spec: PipeSpec = {
	name: "approvals",
	stages: [
		{ user: { use: "findUser", from: "$input.userId" } },
		{ approval: { wait: { data: { user: "$user.id" }, validate: "approve" } } },
		{ result: { value: { id: "$user.id", approved: "$approval.approved" } } },
	],
};

let server: ReturnType<typeof Bun.serve>;
let base: string;
beforeAll(() => {
	server = Bun.serve({ port: 0, fetch: createApi() });
	base = `http://localhost:${server.port}`;
});
afterAll(() => server.stop(true));

const post = (path: string, body: unknown) =>
	fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body) });

test("registers a spec, suspends at the wait, refuses a bad answer, ends on a good one", async () => {
	const transport = httpTransport(`${base}/api`);

	const invalid = await post("/api/pipes", {
		name: "x",
		stages: [{ a: { use: "nope" } }],
	});
	expect(invalid.status).toBe(422);
	expect((await invalid.json()).issues.length).toBeGreaterThan(0);

	expect((await post("/api/pipes", spec)).status).toBe(200);
	const started = await transport.request({
		type: "start",
		pipe: "approvals",
		input: { userId: "u1" },
	});
	if (started.type !== "run" || !started.run) throw new Error("no run");
	const { runId, status, waits } = started.run;
	expect(status).toBe("suspended");
	const token = waits[0]?.token;
	if (!token) throw new Error("no wait");

	const command = {
		type: "signal",
		token,
		payload: { approved: "yes" },
	};
	const refused = await post("/api/commands", command);
	expect(refused.status).toBe(422);
	expect(await transport.request({ type: "get", runId })).toMatchObject({
		run: { status: "suspended" },
	});

	const accepted = await post("/api/commands", {
		...command,
		payload: { approved: true },
	});
	expect(accepted.status).toBe(200);
	expect(await transport.request({ type: "get", runId })).toMatchObject({
		run: { status: "ok", output: { id: "u1", approved: true } },
	});
	const history = await transport.request({ type: "history", runId });
	if (history.type !== "events") throw new Error("no history");
	expect(
		history.events.some((e) => e.type === "node:end" && e.path === "approval"),
	).toBe(true);
});
