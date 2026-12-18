/**
 * Smoke of every package from its tarball: packs @esteira/core and each packages/* into a scratch directory,
 * installs all the .tgz (plus the peers react, react-dom and @opentelemetry/api, from the registry) into an
 * empty project, and runs one .mjs on Node >= 22 and on Bun that imports every package and uses it once. The
 * esteira bin then draws and serializes a pipe of a module of that project, and the esteira-mcp bin answers an
 * initialize over stdio. The types of every package are compiled with `skipLibCheck: false` (with @types/react,
 * which a TypeScript project with React has). The scratch directory is
 * ESTEIRA_SMOKE_DIR or the system temporary directory. Layer: tooling (not shipped).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildPackage, PACKAGES } from "./build-package";
import { checkConsumerTypes } from "./consumer-types";
import { packedEntry } from "./npm-pack";

const root = resolve(import.meta.dir, "..");
const base = process.env.ESTEIRA_SMOKE_DIR ?? tmpdir();
mkdirSync(base, { recursive: true });
const work = mkdtempSync(join(base, "esteira-packages-"));

const FLOWS = `
import { pipe } from "@esteira/core";
const twice = (s) => s.input * 2;
const plusOne = (s) => s.twice + 1;
export const calc = pipe("calc")({ twice }, { plusOne });
export const registry = { functions: { twice, plusOne } };
`;

const SMOKE = `
import assert from "node:assert/strict";
import { pipe } from "@esteira/core";
import { createEngine } from "@esteira/core/durable";
import { memoryEvents, memoryStore } from "@esteira/core/testing";
import { cli } from "@esteira/cli";
import { toTypeScript } from "@esteira/codegen";
import { DashboardStyles, RunList } from "@esteira/dashboard";
import { SpecEditor, specJSON } from "@esteira/editor";
import { fetchHandler, httpTransport } from "@esteira/http";
import { childCli, createServer } from "@esteira/mcp";
import { ESTEIRA_TRACER_NAME, otelObserver } from "@esteira/otel";
import { blocksOf, ghostRegistry, validateSpecWith } from "@esteira/ui-model";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { calc, registry } from "./flows.mjs";

// core + http: a durable engine served by fetchHandler and driven by httpTransport over an in-process fetch
const engine = createEngine({ pipes: { calc }, store: memoryStore(), events: memoryEvents() });
const handler = fetchHandler(engine, { basePath: "/api" });
const transport = httpTransport("http://esteira.test/api", { fetch: (input, init) => handler(new Request(input, init)) });
const reply = await transport.request({ type: "start", pipe: "calc", input: 3 });
assert.equal(reply.type, "run");
assert.equal(reply.run.output, 7);

// otel: the observer runs with the no-op tracer of @opentelemetry/api
assert.equal(ESTEIRA_TRACER_NAME, "@esteira/otel");
assert.equal(await calc.run(1, { observers: [otelObserver()] }), 3);

// core toJSON({ registry }) -> ui-model -> codegen
const spec = calc.toJSON({ registry });
assert.deepEqual(spec.stages, [{ twice: { use: "twice" } }, { plusOne: { use: "plusOne" } }]);
const manifest = { functions: { twice: {}, plusOne: {} } };
assert.equal(typeof ghostRegistry, "function");
assert.deepEqual(validateSpecWith(spec, manifest), []);
assert.equal(blocksOf(spec).length, 2);
const source = toTypeScript(spec, { imports: { functions: { twice: { from: "./flows" }, plusOne: { from: "./flows" } } } });
assert.match(source, /from "@esteira\\/core"/);

// dashboard and editor: the components render on the server
assert.match(renderToStaticMarkup(createElement(DashboardStyles)), /<style/);
assert.equal(typeof RunList, "function");
assert.match(renderToStaticMarkup(createElement(SpecEditor, { spec, manifest, onChange() {} })), /twice/);
assert.equal(JSON.parse(specJSON(spec)).name, "calc");

// cli, as a function
const out = [];
const io = { out: (t) => out.push(t), err() {}, raw() {}, isTTY: false, cwd: process.cwd(), tmpdir: process.cwd(), open() {} };
assert.equal(await cli(["tree", "flows.mjs"], io), 0);
assert.match(out.join("\\n"), /plusOne/);

// mcp: the server is built over the manifest, unconnected
assert.equal(typeof createServer({ manifest }).connect, "function");
assert.equal(typeof childCli, "function");
console.log("ok " + (typeof Bun === "undefined" ? "node " + process.versions.node : "bun " + Bun.version));
`;

function exec(
	cmd: string[],
	cwd: string,
): { ok: boolean; out: string; stdout: string } {
	const result = Bun.spawnSync(cmd, { cwd, stderr: "pipe" });
	const stdout = result.stdout.toString();
	return {
		ok: result.exitCode === 0,
		out: `${stdout}${result.stderr.toString()}`.trim(),
		stdout,
	};
}

/** The stdout of a command that must succeed: for output that is parsed (npm warns on stderr). */
function mustStdout(cmd: string[], cwd: string): string {
	const result = exec(cmd, cwd);
	if (!result.ok) throw new Error(`${cmd.join(" ")} failed:\n${result.out}`);
	return result.stdout;
}

function must(cmd: string[], cwd: string): string {
	const result = exec(cmd, cwd);
	if (!result.ok) throw new Error(`${cmd.join(" ")} failed:\n${result.out}`);
	return result.out;
}

function pack(dir: string, to: string): string {
	const packed = packedEntry<{ filename: string }>(
		mustStdout(["npm", "pack", "--json", "--pack-destination", to], dir),
	);
	return join(to, packed.filename.replace(/^@/, "").replace("/", "-"));
}

try {
	must(["bun", "run", "build"], root);
	const packDir = join(work, "pack");
	mkdirSync(packDir);
	const tarballs = [pack(root, packDir)];
	for (const name of PACKAGES) {
		buildPackage(name);
		tarballs.push(pack(join(root, "packages", name), packDir));
	}

	const project = join(work, "project");
	mkdirSync(project);
	writeFileSync(
		join(project, "package.json"),
		JSON.stringify({
			name: "esteira-packages-smoke",
			private: true,
			type: "module",
		}),
	);
	must(
		[
			"npm",
			"install",
			...tarballs,
			"react@^19",
			"react-dom@^19",
			"@types/react@^19",
			"@opentelemetry/api@^1.9.0",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
		],
		project,
	);
	writeFileSync(join(project, "flows.mjs"), FLOWS);
	writeFileSync(join(project, "smoke.mjs"), SMOKE);

	const node = must(["node", "-p", "process.versions.node"], project);
	if (Number(node.split(".")[0]) < 22)
		throw new Error(`Node >= 22 needed, found ${node}`);
	console.log(must(["node", "smoke.mjs"], project));
	console.log(must(["bun", "smoke.mjs"], project));

	checkConsumerTypes(
		project,
		PACKAGES.map((name) => `@esteira/${name}`),
	);

	// the bin, as a user runs it
	const bin = join(project, "node_modules/.bin/esteira");
	const tree = must([bin, "tree", "flows.mjs"], project);
	if (!tree.includes("plusOne"))
		throw new Error(`esteira tree printed:\n${tree}`);
	const spec = JSON.parse(
		must([bin, "json", "flows.mjs", "--strict"], project),
	);
	if (spec.stages?.[0]?.twice?.use !== "twice")
		throw new Error(`esteira json printed:\n${JSON.stringify(spec)}`);
	const link = must([bin, "mermaid", "flows.mjs", "--link"], project);
	if (!link.startsWith("https://mermaid.live/edit#pako:"))
		throw new Error(`esteira mermaid --link printed:\n${link}`);
	console.log("ok bin esteira (tree, json --strict, mermaid --link)");

	// the MCP bin, as a client starts it: one initialize on stdin, the answer on stdout
	const hello = {
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "smoke", version: "0" },
		},
	};
	const served = Bun.spawnSync(
		[join(project, "node_modules/.bin/esteira-mcp"), "--allow-run"],
		{
			cwd: project,
			stdin: Buffer.from(`${JSON.stringify(hello)}\n`),
			stderr: "pipe",
			timeout: 30_000,
		},
	);
	const answer = served.stdout.toString();
	if (!answer.includes('"name":"esteira"'))
		throw new Error(
			`esteira-mcp answered:\n${answer}\n${served.stderr.toString()}`,
		);
	console.log("ok bin esteira-mcp (initialize)");
	console.log("smoke:packages: ok");
} finally {
	rmSync(work, { recursive: true, force: true });
}
