/**
 * Tree-shaking guard: a bundle whose entry only declares a pipe and runs it must not carry the code of the
 * exports it never imports (monitor, toMermaid). Each feature is recognised by a string that only its module
 * contains. package.json says "sideEffects": false and no module configures anything at import time:
 * `pipe` is built by src/compose.ts and carries its use cases (consumer.test.ts runs such a bundle).
 */
import { expect, test } from "bun:test";

const ENTRY = new URL("./entry.ts", import.meta.url).pathname;

/** Unique strings, by feature. */
const SEPARATE_EXPORTS = {
	monitor: ["monitor: limit must be"],
	toMermaid: ["flowchart TD"],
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

// Not checked, by decision: resume, toJSON and pipe.fromJSON stay methods of the pipe (a smaller API, one
// object to learn), so a bundle that uses pipe() keeps their code. Dropping it would need them out of the
// method API, as separate exports, which the section 2b budget of the root entry does not allow.
