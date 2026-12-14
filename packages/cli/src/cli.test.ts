import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "./cli";
import type { Io } from "./io";

const fixtures = join(import.meta.dir, "fixtures.ts");
let dir = "";

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "esteira-cli-"));
	await writeFile(
		join(dir, "calc.json"),
		JSON.stringify({
			name: "calc",
			stages: [
				{ a: { use: "double", from: "$input" } },
				{ b: { use: "inc", from: "$a" } },
			],
		}),
	);
	await writeFile(
		join(dir, "broken.json"),
		JSON.stringify({ name: "broken", stages: [{ a: { use: "nope" } }] }),
	);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

interface Run {
	code: number;
	out: string;
	err: string;
	raw: string;
	opened: string[];
}

async function esteira(args: string[], tty = false): Promise<Run> {
	const out: string[] = [];
	const err: string[] = [];
	const opened: string[] = [];
	let raw = "";
	const io: Io = {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		raw: (t) => {
			raw += t;
		},
		isTTY: tty,
		cwd: dir,
		tmpdir: dir,
		open: (f) => opened.push(f),
	};
	const code = await cli(args, io);
	return { code, out: out.join("\n"), err: err.join("\n"), raw, opened };
}

async function inflate(link: string): Promise<{ code: string }> {
	const data = link.split("#pako:")[1] ?? "";
	const b64 = data.replaceAll("-", "+").replaceAll("_", "/");
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	const stream = new Blob([bytes])
		.stream()
		.pipeThrough(new DecompressionStream("deflate"));
	return JSON.parse(await new Response(stream).text());
}

describe("seeing pipes", () => {
	test("list names every pipe a module exports", async () => {
		const r = await esteira(["list", fixtures]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("checkout  async  3 stages");
		expect(r.out).toContain("approval  async  3 stages");
		expect(r.out).toContain("totals  sync  2 stages");
	});

	test("tree draws one pipe, or all of them without --pipe", async () => {
		const one = await esteira(["tree", fixtures, "--pipe", "checkout"]);
		expect(one.out).toContain("payment [strategy]");
		expect(one.out).toContain("card  retry=1");
		expect(one.out).not.toContain("totals");
		const all = await esteira(["tree", fixtures]);
		expect(all.out).toContain("checkout");
		expect(all.out).toContain("totals");
	});

	test("mermaid prints the code, a link that decodes to it, a file and a page it opens", async () => {
		const code = await esteira(["mermaid", fixtures, "--pipe", "checkout"]);
		expect(code.out.startsWith("flowchart TD")).toBe(true);

		const link = await esteira([
			"mermaid",
			fixtures,
			"--pipe",
			"checkout",
			"--link",
		]);
		expect(link.out).toStartWith("https://mermaid.live/edit#pako:");
		expect((await inflate(link.out)).code).toBe(code.out);

		const html = await esteira([
			"mermaid",
			fixtures,
			"--pipe",
			"checkout",
			"--out",
			"checkout.html",
		]);
		expect(html.out).toBe("");
		const page = await readFile(join(dir, "checkout.html"), "utf8");
		expect(page).toContain('<pre class="mermaid">');
		expect(page).toContain("flowchart TD");

		const md = await esteira([
			"mermaid",
			fixtures,
			"--pipe",
			"checkout",
			"-o",
			"checkout.md",
		]);
		expect(md.code).toBe(0);
		expect(await readFile(join(dir, "checkout.md"), "utf8")).toContain(
			"```mermaid\nflowchart TD",
		);

		const open = await esteira([
			"mermaid",
			fixtures,
			"--pipe",
			"checkout",
			"--open",
		]);
		expect(open.opened).toHaveLength(1);
		expect(await readFile(open.opened[0] as string, "utf8")).toContain(
			"flowchart TD",
		);
	});

	test("a spec is drawn without a registry, and run only with one", async () => {
		const drawn = await esteira(["tree", "calc.json"]);
		expect(drawn.code).toBe(0);
		expect(drawn.out).toContain("calc");
		const refused = await esteira(["run", "calc.json", "--input", "3"]);
		expect(refused.code).toBe(2);
		expect(refused.err).toContain("--registry");
		const ran = await esteira([
			"run",
			"calc.json",
			"--registry",
			fixtures,
			"--input",
			"3",
		]);
		expect(ran.code).toBe(0);
		expect(ran.out).toContain("output: 7");
	});
});

describe("running", () => {
	test("a run that finishes prints its tree, the chosen case and the output", async () => {
		const r = await esteira([
			"run",
			fixtures,
			"--pipe",
			"checkout",
			"--input",
			'{"id":"o1","amount":10,"method":"pix"}',
		]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("✓ ok");
		expect(r.out).toContain("→ pix");
		expect(r.out).toContain('"receipt": "pix-o1"');
	});

	test("a failed run prints where it failed, exits 1 and saves the snapshot", async () => {
		const r = await esteira([
			"run",
			fixtures,
			"--pipe",
			"checkout",
			"--input",
			'{"id":"o2","amount":10,"method":"card","declined":true}',
			"--save",
			"failed.json",
			"--mermaid",
		]);
		expect(r.code).toBe(1);
		expect(r.out).toContain("✗ CardDeclined: insufficient funds");
		expect(r.out).toContain(
			"at: checkout › payment:card  attempt 2  phase step",
		);
		expect(r.out).toContain("classDef");
		const saved = JSON.parse(await readFile(join(dir, "failed.json"), "utf8"));
		expect(saved.pipe).toBe("checkout");
		expect(saved.at).toBe("payment");
	});

	test("a suspended run lists its waits; resume with --signal finishes it", async () => {
		const run = await esteira([
			"run",
			fixtures,
			"--pipe",
			"approval",
			"--input",
			'{"amount":30}',
			"--save",
			"wait.json",
		]);
		expect(run.code).toBe(0);
		expect(run.out).toContain("suspended, waiting for:");
		expect(run.out).toContain("⏸ approval  token=");
		expect(run.out).toContain('data={"amount":30}');

		const refused = await esteira([
			"resume",
			fixtures,
			"--snapshot",
			"wait.json",
			"--signal",
			'approval={"approved":"yes"}',
		]);
		expect(refused.code).toBe(1);
		expect(refused.out).toContain("TypeError: approved must be a boolean");
		expect(refused.out).toContain("phase signal");
		// Nothing ran: no tree without statuses.
		expect(refused.out).not.toContain("├─");

		// --save keeps the suspended snapshot, which a refused signal leaves valid.
		const kept = await esteira([
			"resume",
			fixtures,
			"--snapshot",
			"wait.json",
			"--signal",
			"approval=true",
			"--save",
			"kept.json",
		]);
		expect(kept.code).toBe(1);
		expect(JSON.parse(await readFile(join(dir, "kept.json"), "utf8"))).toEqual(
			JSON.parse(await readFile(join(dir, "wait.json"), "utf8")),
		);

		const done = await esteira([
			"resume",
			fixtures,
			"--snapshot",
			"wait.json",
			"--signal",
			'approval={"approved":true}',
		]);
		expect(done.code).toBe(0);
		expect(done.out).toContain("↺");
		expect(done.out).toContain('output: "refunded"');
	});

	test("a sync pipe runs too", async () => {
		const r = await esteira([
			"run",
			fixtures,
			"--pipe",
			"totals",
			"--input",
			"[1,2,3]",
		]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("output: 12");
	});

	test("--events prints one JSON line per event", async () => {
		const r = await esteira([
			"run",
			fixtures,
			"--pipe",
			"totals",
			"--input",
			"[1]",
			"--events",
			"--capture",
		]);
		const lines = r.out.split("\n").filter((l) => l.startsWith("{"));
		expect(JSON.parse(lines[0] as string).type).toBe("run:start");
		expect(lines.some((l) => l.includes('"output":2'))).toBe(true);
	});

	test("--watch redraws in a terminal", async () => {
		const r = await esteira(
			[
				"run",
				fixtures,
				"--pipe",
				"checkout",
				"--input",
				'{"id":"o3","amount":1,"method":"pix"}',
				"--watch",
			],
			true,
		);
		expect(r.raw).toContain("\x1b[");
		expect(r.raw).toContain("receipt  ✓ ok");
	});
});

describe("snapshots and specs", () => {
	test("snapshot tells where a run stopped, and draws it with its pipe", async () => {
		await esteira([
			"run",
			fixtures,
			"--pipe",
			"approval",
			"--input",
			'{"amount":5}',
			"--save",
			"s.json",
		]);
		const bare = await esteira(["snapshot", "s.json"]);
		expect(bare.out).toContain("suspended at approval");
		expect(bare.out).toContain("order  ok");
		const drawn = await esteira(["snapshot", "s.json", fixtures]);
		expect(drawn.out).toContain("approval  ⏸");
		const needsPipe = await esteira(["snapshot", "s.json", "--mermaid"]);
		expect(needsPipe.code).toBe(2);
	});

	test("validate lists the issues of a spec", async () => {
		expect(
			(await esteira(["validate", "calc.json", "--registry", fixtures])).out,
		).toContain("✓ valid");
		const broken = await esteira([
			"validate",
			"broken.json",
			"--registry",
			fixtures,
		]);
		expect(broken.code).toBe(1);
		expect(broken.out).toContain("unknown_function");
	});
});

describe("json: a pipe as a spec", () => {
	test("a pipe of registered functions is a full spec, which validates and runs", async () => {
		const r = await esteira(["json", fixtures, "--pipe", "registered"]);
		expect(r.code).toBe(0);
		expect(r.err).toBe("");
		expect(JSON.parse(r.out)).toEqual({
			format: "esteira-spec/1",
			name: "registered",
			mode: "async",
			stages: [
				{ twice: { use: "twice" } },
				{ plusOne: { use: "plusOne", retry: { times: 1 } } },
			],
		});
		const saved = await esteira([
			"json",
			fixtures,
			"--pipe",
			"registered",
			"--out",
			"registered.json",
			"--strict",
		]);
		expect(saved.code).toBe(0);
		expect(saved.out).toBe("");
		const valid = await esteira([
			"validate",
			"registered.json",
			"--registry",
			fixtures,
		]);
		expect(valid.out).toContain("✓ valid");
		const ran = await esteira([
			"run",
			"registered.json",
			"--registry",
			fixtures,
			"--input",
			"3",
		]);
		expect(ran.out).toContain("output: 7");
	});

	test("inline functions are listed as opaque, and --strict exits 1", async () => {
		const r = await esteira(["json", fixtures, "--pipe", "checkout"]);
		expect(r.code).toBe(0);
		expect(JSON.parse(r.out).stages[0].validate.opaque).toBe("step");
		expect(r.err).toContain("opaque: validate (step): its function is inline");
		expect(r.err).toContain(
			"opaque: payment (strategy): its selector is a function",
		);
		expect(r.err).toContain("3 nodes are opaque");
		expect(
			(await esteira(["json", fixtures, "--pipe", "checkout", "--strict"]))
				.code,
		).toBe(1);
	});

	test("a spec comes back as it is", async () => {
		const r = await esteira(["json", "calc.json"]);
		expect(JSON.parse(r.out).stages).toEqual([
			{ a: { use: "double", from: "$input" } },
			{ b: { use: "inc", from: "$a" } },
		]);
	});
});

describe("mistakes in the command line", () => {
	test("exit 2 with a hint", async () => {
		for (const args of [
			["nope"],
			["tree", fixtures, "--bogus"],
			["tree", fixtures, "--input", "1"],
			["mermaid", fixtures],
			["run", "missing.ts"],
			["run", fixtures, "--pipe", "checkout", "--input", "{not json"],
		]) {
			const r = await esteira(args);
			expect(r.code, args.join(" ")).toBe(2);
			expect(r.err).toContain("esteira --help");
		}
	});

	test("--help prints the usage", async () => {
		const r = await esteira(["--help"]);
		expect(r.code).toBe(0);
		expect(r.out).toContain("usage: esteira <command>");
	});
});
