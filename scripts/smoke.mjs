// Runs the built package on plain Node, through every entry of package.json: `bun run smoke`.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createEngine } from "../dist/durable/index.js";
import { codec, EsteiraError, failureOf, pipe } from "../dist/index.js";
import { monitor, renderTree, toMermaid } from "../dist/observe/index.js";
import { fromJSON, validateSpec } from "../dist/spec/index.js";
import {
	deferred,
	manualClock,
	recordEvents,
	walker,
} from "../dist/testing/index.js";

// Every entry of package.json resolves to a built module.
const pkg = JSON.parse(
	await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
for (const [entry, target] of Object.entries(pkg.exports)) {
	if (typeof target === "string") continue;
	const loaded = await import(new URL(`../${target.import}`, import.meta.url));
	assert.ok(Object.keys(loaded).length > 0, `${entry} exports nothing`);
}

// esteira: exactly the four values of the budget.
const root = await import("../dist/index.js");
assert.deepEqual(Object.keys(root).sort(), [
	"EsteiraError",
	"codec",
	"failureOf",
	"pipe",
]);
assert.equal(typeof pipe, "function");
assert.equal(typeof pipe.sync, "function");
assert.equal(typeof fromJSON, "function");
assert.equal("fromJSON" in pipe, false);
assert.equal(typeof codec, "function");
assert.equal(typeof EsteiraError, "function");

const pay = pipe("pay")(
	{ auth: () => true },
	{ capture: (s) => ({ ok: s.auth }) },
);
const smoke = pipe("smoke")(
	{ a: () => 1 },
	{
		parallel: { b: () => 2, c: { pipe: pay, from: () => ({}) } },
		concurrency: 2,
	},
	{ d: { when: () => true, run: () => 3 } },
	{
		e: {
			strategy: () => "x",
			cases: { x: () => 4, y: { run: pay, retry: { times: 1 } } },
			otherwise: () => 5,
		},
	},
	{
		f: {
			run: () => new Date(0),
			codec: codec(
				(v) => v.getTime(),
				(x) => new Date(x),
			),
		},
	},
);
assert.deepEqual(
	smoke.describe().children.map((c) => c.path),
	["a", "(b+c)", "d", "e", "f"],
);
assert.equal(smoke.describe(), smoke.describe());
assert.throws(
	() => pipe("bad")({ a: () => 1 }, { a: () => 2 }),
	(error) =>
		error instanceof EsteiraError &&
		error.code === "declaration" &&
		error.details.code === "duplicate-name",
);
const watch = monitor();
const records = recordEvents();
const out = await smoke.run(1, { observers: [watch, records], runId: "r1" });
assert.ok(out instanceof Date);
assert.equal(watch.get("r1")?.status, "ok");
assert.ok(records.events.length > 0);
assert.match(renderTree(smoke.describe(), watch.get("r1")), /smoke/);
assert.match(toMermaid(smoke.describe()), /flowchart TD/);

const sync = pipe.sync("sync")(
	{ a: (s) => s.input + 1 },
	{ b: (s) => s.a * 2 },
);
assert.equal(sync.run(1), 4);

// The errors of the library are one class, discriminated by code.
const strategy = pipe.sync("s")({
	k: { strategy: () => "z", cases: { a: () => 1 } },
});
try {
	strategy.run(0);
	assert.fail("did not throw");
} catch (error) {
	assert.ok(error instanceof EsteiraError);
	assert.equal(error.code, "unmatched-case");
	assert.deepEqual(error.details, { path: "k", key: "z" });
	assert.equal(failureOf(error)?.phase, "choice");
}
await assert.rejects(smoke.resume({}), (error) => {
	return error instanceof EsteiraError && error.code === "snapshot-mismatch";
});

// @esteira/core/spec
assert.deepEqual(
	validateSpec(
		{ name: "j", stages: [{ a: { use: "f" } }] },
		{ functions: {} },
	).map((issue) => issue.code),
	["unknown_function"],
);
assert.throws(
	() => fromJSON({ name: "j", stages: [{ a: { use: "f" } }] }, {}),
	(error) => error instanceof EsteiraError && error.code === "invalid-spec",
);

// @esteira/core/durable: an engine over a store of the smoke itself (the library ships none).
const runs = new Map();
const store = {
	async create(record) {
		const existing = runs.get(record.runId);
		if (existing) return { created: false, record: existing };
		runs.set(record.runId, structuredClone(record));
		return { created: true, record };
	},
	async get(runId) {
		return runs.get(runId);
	},
	async update(record, expected) {
		if (runs.get(record.runId)?.revision !== expected) return false;
		runs.set(record.runId, structuredClone(record));
		return true;
	},
	async findWait(token) {
		return [...runs.values()].find((r) =>
			r.waits.some((w) => w.token === token),
		);
	},
	async list() {
		return { runs: [...runs.values()] };
	},
};
const approve = pipe("approve")({ ask: { wait: {} } }, { done: (s) => s.ask });
const engine = createEngine({ pipes: { approve, sync }, store });
const waiting = await engine.start("approve", 0, { runId: "d1" });
assert.equal(waiting.status, "suspended");
const answered = await engine.signal({ token: waiting.waits[0].token }, "yes");
assert.equal(answered.status, "ok");
assert.equal(answered.output, "yes");
assert.equal((await engine.start("sync", 1)).output, 4);

// @esteira/core/testing
const clock = manualClock();
assert.equal(clock.now(), 0);
const gate = deferred();
gate.resolve();
await gate.promise;
const steps = walker(sync, 1);
assert.equal((await steps.next()).path, "a");
console.log("smoke: ok");
