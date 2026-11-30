/**
 * Tree-shaking guard: a bundle whose entry only declares a pipe and runs it must not carry the code of the
 * exports it never imports (monitor, toMermaid). Each feature is recognised by a string that only its module
 * contains. package.json says "sideEffects": false and no module configures anything at import time except
 * src/compose.ts, which is kept because the entry uses its `pipe` export.
 */
import { expect, test } from "bun:test";

const ENTRY = new URL("./entry.ts", import.meta.url).pathname;

/** Unique strings, by feature. */
const SEPARATE_EXPORTS = {
	monitor: ["monitor: limit must be"],
	toMermaid: ["flowchart TD"],
};
const PIPE_METHODS = {
	"fromJSON / toJSON": ["InvalidSpec", "Invalid pipe spec"],
	resume: ["SnapshotMismatch", "its structure changed"],
};

async function bundle(): Promise<string> {
	const result = await Bun.build({
		entrypoints: [ENTRY],
		minify: false,
		target: "browser",
	});
	expect(result.success).toBe(true);
	return (await result.outputs[0]?.text()) ?? "";
}

function present(code: string, markers: Record<string, string[]>): string[] {
	return Object.entries(markers).flatMap(([feature, list]) =>
		list.filter((m) => code.includes(m)).map((m) => `${feature}: ${m}`),
	);
}

test("a bundle that only runs a pipe has no monitor and no toMermaid code", async () => {
	const code = await bundle();
	expect(present(code, SEPARATE_EXPORTS)).toEqual([]);
});

// toJSON, fromJSON and resume are methods of the pipe object, so a bundler cannot drop them while
// pipe() is used: dropping them needs them out of the method API (for example a separate entry point).
test.todo("a bundle that only runs a pipe has no toJSON, fromJSON or resume code", async () => {
	expect(present(await bundle(), PIPE_METHODS)).toEqual([]);
});
