// Runs the built package on plain Node: `bun run smoke`.
import assert from "node:assert/strict";
import { codec, DeclarationError, pipe } from "../dist/index.js";

assert.equal(typeof pipe, "function");
assert.equal(typeof pipe.sync, "function");
assert.equal(typeof codec, "function");
assert.equal(typeof DeclarationError, "function");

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
	{ d: { when: () => true, then: () => 3 } },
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
	DeclarationError,
);
const out = await smoke.run(1);
assert.ok(out instanceof Date);
const sync = pipe.sync("sync")(
	{ a: (s) => s.input + 1 },
	{ b: (s) => s.a * 2 },
);
assert.equal(sync.run(1), 4);
// Parts not installed yet answer with a clear error instead of failing silently.
if (typeof smoke.resume === "function") {
	try {
		await smoke.resume({});
	} catch (error) {
		assert.ok(error instanceof Error);
	}
}
console.log("smoke: ok");
