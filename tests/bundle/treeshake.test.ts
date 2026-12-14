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
	fromJSON: ["the registry must be an object", "expression nested too deeply"],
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

test("a bundle that only runs a pipe has no monitor, toMermaid nor spec-loading code", async () => {
	const code = await bundle();
	expect(present(code, SEPARATE_EXPORTS)).toEqual([]);
});

// Not checked, by decision: resume and toJSON stay methods of the pipe (a smaller API, one object to learn),
// so a bundle that uses pipe() keeps their code. fromJSON left `pipe` in 0.10 for @esteira/core/spec, and the
// test above checks that its validator and expression parser stay out.
