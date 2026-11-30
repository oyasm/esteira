/**
 * Architecture guard: enforces the dependency rule of the target layout
 * (domain <- declare <- exec <- persist | spec | observe <- durable).
 * Files still at the root of src/ are classified by ROOT_LAYER until they migrate into folders.
 */
import { expect, test } from "bun:test";

type Layer =
	| "domain"
	| "declare"
	| "exec"
	| "persist"
	| "spec"
	| "observe"
	| "durable";

/** Inner layers have lower ranks; persist, spec and observe are peers and must not import each other. */
const RANK: Record<Layer, number> = {
	domain: 0,
	declare: 1,
	exec: 2,
	persist: 3,
	spec: 3,
	observe: 3,
	durable: 4,
};

/** Target layer of each file that still lives at the root of src/ (key: path without extension). */
const ROOT_LAYER: Record<string, Layer> = {
	clock: "exec",
	compile: "declare",
	describe: "domain",
	errors: "domain",
	events: "observe",
	frame: "exec",
	json: "spec",
	mermaid: "observe",
	monitor: "observe",
	nodes: "declare",
	parallel: "exec",
	pipe: "declare",
	policy: "exec",
	render: "observe",
	resume: "persist",
	run: "exec",
	"run-sync": "exec",
	runtime: "exec",
	snapshot: "persist",
	tree: "domain",
	types: "declare",
	version: "domain",
};

/**
 * Known violations, as "importer -> imported" (paths relative to src/). Each one is migration
 * debt: the list may only shrink, and the test fails when an entry no longer occurs.
 */
const ALLOWED_VIOLATIONS: Record<string, string> = {
	// Description and CompiledNode types still live in compile.ts (declare); they move to domain/.
	"describe.ts -> compile.ts":
		"Description/CompiledNode types move to domain/node.ts",
	"tree.ts -> compile.ts": "Description type moves to domain/description.ts",
	"version.ts -> compile.ts": "CompiledPipe/Description types move to domain/",
	// NodeKind, Mode and NodeStatus are declared in the public types module (declare).
	"tree.ts -> types.ts": "NodeKind/NodeStatus move to domain/",
	"version.ts -> types.ts": "Mode/NodeKind move to domain/",
	// pipe.ts late-binds the run installers through runtime.ts (exec); ends with "no late binding".
	"pipe.ts -> runtime.ts":
		"late binding is replaced by direct use-case imports",
};

const SRC = new URL("./", import.meta.url).pathname;

/** Outermost consumers: they may import anything. */
function isUnrestricted(key: string): boolean {
	return key === "index" || key === "testing" || key.startsWith("testing/");
}

function layerOf(key: string): Layer | undefined {
	const first = key.split("/")[0] as string;
	if (first in RANK && key.includes("/")) return first as Layer;
	return ROOT_LAYER[key];
}

function resolveKey(importer: string, specifier: string): string {
	const parts = importer.split("/").slice(0, -1);
	for (const part of specifier.split("/")) {
		if (part === "..") parts.pop();
		else if (part !== ".") parts.push(part);
	}
	return parts
		.join("/")
		.replace(/\.ts$/, "")
		.replace(/\/index$/, "");
}

const IMPORT =
	/(?:import|export)\s[^"';]*?from\s*["'](\.[^"']*)["']|import\s*["'](\.[^"']*)["']/g;

async function productionFiles(): Promise<string[]> {
	const files: string[] = [];
	for await (const path of new Bun.Glob("**/*.ts").scan(SRC)) {
		if (path.endsWith(".test.ts") || /(^|\/|\.)fixtures\.ts$/.test(path))
			continue;
		files.push(path);
	}
	return files.sort();
}

async function findViolations(): Promise<string[]> {
	const violations: string[] = [];
	for (const file of await productionFiles()) {
		const from = file.replace(/\.ts$/, "").replace(/\/index$/, "");
		if (isUnrestricted(from)) continue;
		const fromLayer = layerOf(from);
		if (!fromLayer)
			throw new Error(`${file} has no layer: add it to ROOT_LAYER`);
		const text = await Bun.file(SRC + file).text();
		for (const match of text.matchAll(IMPORT)) {
			const to = resolveKey(file, (match[1] ?? match[2]) as string);
			const toLayer = isUnrestricted(to) ? undefined : layerOf(to);
			const outward =
				toLayer === undefined ? true : RANK[toLayer] > RANK[fromLayer];
			const peer =
				toLayer !== undefined &&
				toLayer !== fromLayer &&
				RANK[toLayer] === RANK[fromLayer];
			if (outward || peer) violations.push(`${file} -> ${to}.ts`);
		}
	}
	return [...new Set(violations)].sort();
}

test("imports point only to the same or an inner layer", async () => {
	const unexpected = (await findViolations()).filter(
		(v) => !(v in ALLOWED_VIOLATIONS),
	);
	expect(unexpected).toEqual([]);
});

test("ALLOWED_VIOLATIONS lists only violations that still occur", async () => {
	const found = new Set(await findViolations());
	const stale = Object.keys(ALLOWED_VIOLATIONS).filter((v) => !found.has(v));
	expect(stale).toEqual([]);
});
