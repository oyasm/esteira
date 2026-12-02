import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { monitor, renderTree } from "@esteira/core/observe";
import { render } from "ink-testing-library";
import { cli } from "./cli";
import { run } from "./commands";
import { COMMANDS } from "./commands-table";
import { completion, SHELLS } from "./completion";
import * as fixtures from "./fixtures";
import { detectLocale, en, localeOf } from "./i18n";
import { pt } from "./i18n/pt";
import type { Io } from "./io";
import { resolveMode } from "./mode";
import { looksLikePipeModule, pipeFiles } from "./scan";
import { Session } from "./session";
import { suggest } from "./suggest";
import type { Rich } from "./ui/contract";
import { Prompt } from "./ui/Prompt";
import { RunScreen } from "./ui/RunScreen";
import { Select } from "./ui/Select";
import { box, painter, strip, width } from "./ui/theme";
import { join as joinLine, tokenize } from "./ui/tree-tokens";

const file = join(import.meta.dir, "fixtures.ts");

interface Run {
	code: number;
	out: string;
	err: string;
}

async function esteira(args: string[], extra: Partial<Io> = {}): Promise<Run> {
	const out: string[] = [];
	const err: string[] = [];
	const io: Io = {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		raw: (t) => out.push(t),
		isTTY: false,
		cwd: import.meta.dir,
		tmpdir: import.meta.dir,
		open: () => {},
		...extra,
	};
	const code = await cli(args, io);
	return { code, out: out.join("\n"), err: err.join("\n") };
}

const tick = () => new Promise((done) => setTimeout(done, 30));

describe("language", () => {
	test("pt from the system locale, en for anything else; the flag and ESTEIRA_LANG win", () => {
		expect(localeOf("pt_BR.UTF-8")).toBe("pt");
		expect(localeOf("pt-PT")).toBe("pt");
		expect(localeOf("en_US.UTF-8")).toBe("en");
		expect(localeOf("C")).toBeUndefined();
		expect(detectLocale(undefined, {})).toBe("en");
		expect(detectLocale(undefined, { LANG: "pt_BR.UTF-8" })).toBe("pt");
		expect(detectLocale(undefined, { LANG: "C" }, "pt-BR")).toBe("pt");
		// the machine's language wins over a terminal's LANG; LC_ALL wins over both
		expect(detectLocale(undefined, { LANG: "en_US.UTF-8" }, "pt-BR")).toBe(
			"pt",
		);
		expect(detectLocale(undefined, { LC_ALL: "en_US.UTF-8" }, "pt-BR")).toBe(
			"en",
		);
		expect(detectLocale(undefined, { LC_ALL: "en_US", LANG: "pt_BR" })).toBe(
			"en",
		);
		expect(detectLocale(undefined, { ESTEIRA_LANG: "pt", LANG: "en_US" })).toBe(
			"pt",
		);
		expect(detectLocale("en", { ESTEIRA_LANG: "pt" })).toBe("en");
	});

	test("every message has its Portuguese", () => {
		expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
		expect(Object.keys(pt.help.command).sort()).toEqual(
			Object.keys(en.help.command).sort(),
		);
		expect(Object.keys(pt.help.flag).sort()).toEqual(
			Object.keys(en.help.flag).sort(),
		);
	});

	test("the CLI speaks the system's language, and --lang overrides it", async () => {
		const ptHelp = await esteira(["--help"], { env: { LANG: "pt_BR.UTF-8" } });
		expect(ptHelp.out).toContain("comandos");
		expect(ptHelp.out).toContain("uso: esteira <command>");
		const enHelp = await esteira(["--help", "--lang", "en"], {
			env: { LANG: "pt_BR.UTF-8" },
		});
		expect(enHelp.out).toContain("usage: esteira <command>");
		const wrong = await esteira(["trre", file], {
			env: { LANG: "pt_BR.UTF-8" },
		});
		expect(wrong.code).toBe(2);
		expect(wrong.err).toContain('comando desconhecido "trre"');
		expect(wrong.err).toContain('você quis dizer "tree"?');
		const run = await esteira(
			[
				"run",
				file,
				"--pipe",
				"checkout",
				"--input",
				'{"id":"a","amount":1,"method":"pix"}',
			],
			{
				env: { LANG: "pt_BR.UTF-8" },
			},
		);
		expect(run.out).toContain("saída:");
		expect(run.out).toContain("✓ ok");
		expect(run.out).toContain("– pulado");
		expect((await esteira(["--lang", "xx", "list", file])).code).toBe(2);
	});
});

describe("mode", () => {
	const io = (extra: Partial<Io>): Io => ({
		out() {},
		err() {},
		raw() {},
		isTTY: true,
		cwd: "",
		tmpdir: "",
		open() {},
		...extra,
	});
	const tty = { isTTY: true };
	test("plain without env, when piped, asked or NO_COLOR; rich only with a terminal's streams", () => {
		expect(resolveMode(io({}), {}).mode).toBe("plain");
		expect(resolveMode(io({ env: {}, isTTY: false }), {}).mode).toBe("plain");
		expect(
			resolveMode(io({ env: { FORCE_COLOR: "1" }, isTTY: false }), {}).mode,
		).toBe("color");
		expect(resolveMode(io({ env: { NO_COLOR: "1" } }), {}).mode).toBe("plain");
		expect(resolveMode(io({ env: {} }), { plain: true }).mode).toBe("plain");
		expect(resolveMode(io({ env: {} }), { json: true }).mode).toBe("plain");
		expect(resolveMode(io({ env: {} }), {}).mode).toBe("color");
		expect(
			resolveMode(io({ env: {}, stdin: tty, stdout: { write() {} } }), {}).mode,
		).toBe("rich");
		expect(
			resolveMode(
				io({ env: { CI: "1" }, stdin: tty, stdout: { write() {} } }),
				{},
			).mode,
		).toBe("color");
		expect(resolveMode(io({ env: { COLORTERM: "truecolor" } }), {}).level).toBe(
			3,
		);
	});

	test("colors only paint: without them the tree is renderTree's", async () => {
		const plain = await esteira(["tree", file, "--pipe", "checkout"]);
		const color = await esteira(["tree", file, "--pipe", "checkout"], {
			env: { FORCE_COLOR: "3" },
		});
		expect(color.out).toContain("\x1b[");
		expect(strip(color.out)).toBe(plain.out);
	});
});

describe("did you mean", () => {
	test("commands, flags and pipes", async () => {
		expect(suggest("trre", Object.keys(COMMANDS))).toBe("tree");
		expect(suggest("valdiate", Object.keys(COMMANDS))).toBe("validate");
		expect(suggest("xyz", Object.keys(COMMANDS))).toBeUndefined();
		const flag = await esteira(["tree", file, "--pipr", "x"]);
		expect(flag.err).toContain('did you mean "--pipe"?');
		const pipe = await esteira(["tree", file, "--pipe", "chekout"]);
		expect(pipe.err).toContain('did you mean "checkout"?');
		const taken = await esteira(["tree", file, "--input", "1"]);
		expect(taken.err).toContain("taken by: run)");
	});
});

describe("the tree in parts", () => {
	test("tokens join back into every line, with and without a run", async () => {
		const texts: string[] = [];
		for (const p of [
			fixtures.checkout,
			fixtures.approval,
			fixtures.totals,
			fixtures.batch,
		])
			texts.push(renderTree(p.describe()));
		const runs: [
			{ describe(): never; start(i: unknown, o: unknown): unknown },
			unknown,
		][] = [
			[
				fixtures.checkout as never,
				{ id: "a", amount: 1, method: "card", declined: true },
			],
			[fixtures.checkout as never, { id: "a", amount: 1, method: "pix" }],
			[fixtures.approval as never, { amount: 1 }],
			[fixtures.batch as never, [1, 2, 3]],
		];
		for (const [p, input] of runs) {
			const live = monitor();
			try {
				await p.start(input, { observers: [live], runId: "r" });
			} catch {}
			texts.push(renderTree(p.describe(), live.get("r")));
		}
		for (const text of texts)
			for (const line of text.split("\n"))
				expect(joinLine(tokenize(line))).toBe(line);
		const failed = tokenize(
			"│  └─ card  retry=1  ✗ error 2ms attempts=2 CardDeclined: insufficient funds",
		);
		expect(failed.label).toBe("card");
		expect(failed.policy).toBe("  retry=1");
		expect(failed.state?.status).toBe("error");
	});
});

describe("--json", () => {
	test("one JSON document for list, run, validate", async () => {
		const list = JSON.parse((await esteira(["list", file, "--json"])).out);
		expect(list.find((p: { key: string }) => p.key === "totals")).toEqual({
			key: "totals",
			name: "totals",
			mode: "sync",
			stages: 2,
		});
		const ok = await esteira([
			"run",
			file,
			"--pipe",
			"totals",
			"--input",
			"[1,2]",
			"--json",
		]);
		expect(JSON.parse(ok.out)).toMatchObject({
			status: "ok",
			output: 6,
			counts: { ok: 2 },
		});
		const failed = await esteira([
			"run",
			file,
			"--pipe",
			"checkout",
			"--json",
			"--input",
			'{"id":"a","amount":1,"method":"card","declined":true}',
		]);
		expect(failed.code).toBe(1);
		expect(JSON.parse(failed.out).error).toMatchObject({
			name: "CardDeclined",
			at: "payment:card",
		});
		const waits = JSON.parse(
			(
				await esteira([
					"run",
					file,
					"--pipe",
					"approval",
					"--input",
					'{"amount":2}',
					"--json",
				])
			).out,
		);
		expect(waits.status).toBe("suspended");
		expect(waits.waits[0].path).toBe("approval");
	});
});

describe("completion", () => {
	test("every shell names every command; the scripts parse", async () => {
		for (const shell of SHELLS) {
			const script = completion(shell, en);
			for (const command of Object.keys(COMMANDS))
				expect(script).toContain(command);
			expect(script).toContain("--pipe");
			const check = Bun.which(shell);
			if (check && shell !== "fish") {
				const r = Bun.spawnSync([check, "-n"], {
					stdin: new TextEncoder().encode(script),
				});
				expect(r.exitCode, `${shell}: ${r.stderr.toString()}`).toBe(0);
			}
		}
		const r = await esteira(["completion", "zsh"]);
		expect(r.out).toContain("#compdef esteira");
		expect((await esteira(["completion", "pwsh"])).code).toBe(2);
		expect(
			(await esteira(["__complete", "pipes", file])).out.split("\n"),
		).toContain("checkout");
	});
});

describe("screens", () => {
	const s = new Session(
		{
			out() {},
			err() {},
			raw() {},
			isTTY: true,
			cwd: "",
			tmpdir: "",
			open() {},
		},
		"en",
		"rich",
		3,
	);

	test("Select filters as you type and chooses with enter", async () => {
		let chosen: string | undefined = "none";
		const ui = render(
			<Select
				s={s}
				title="Which pipe?"
				choices={["approval", "checkout", "totals"].map((v) => ({
					value: v,
					label: v,
				}))}
				onDone={(v) => {
					chosen = v;
				}}
			/>,
		);
		await tick();
		expect(strip(ui.lastFrame() ?? "")).toContain("❯ approval");
		ui.stdin.write("tot");
		await tick();
		expect(strip(ui.lastFrame() ?? "")).not.toContain("checkout");
		ui.stdin.write("\r");
		await tick();
		expect(chosen).toBe("totals");
		ui.unmount();
	});

	test("Prompt refuses bad JSON, then sends good JSON", async () => {
		let answer: unknown = "none";
		const ui = render(
			<Prompt
				s={s}
				title="Answer"
				onDone={(a) => {
					answer = a;
				}}
			/>,
		);
		await tick();
		ui.stdin.write("{bad");
		await tick();
		ui.stdin.write("\r");
		await tick();
		expect(strip(ui.lastFrame() ?? "")).toContain("✗");
		expect(answer).toBe("none");
		for (let i = 0; i < 4; i++) {
			ui.stdin.write("\x7f");
			await tick();
		}
		ui.stdin.write('{"approved":true}');
		await tick();
		ui.stdin.write("\r");
		await tick();
		expect(answer).toEqual({ value: { approved: true } });
		ui.unmount();
	});
});

describe("answering a wait in an interactive terminal", () => {
	test("a refused answer is asked again, its error under the field, and nothing ran", async () => {
		const out: string[] = [];
		const io: Io = {
			out: (t) => out.push(t),
			err: () => {},
			raw: () => {},
			isTTY: true,
			cwd: import.meta.dir,
			tmpdir: import.meta.dir,
			open: () => {},
		};
		const answers = ['{"approved":"yes"}', '{"approved":true}'];
		const details: (readonly string[])[] = [];
		let lives = 0;
		const rich = {
			async prompt(
				_title: string,
				options?: {
					detail?: readonly string[];
					check?: (v: unknown) => string | undefined;
				},
			) {
				details.push(options?.detail ?? []);
				const typed = answers.shift();
				if (typed === undefined) return undefined;
				expect(options?.check?.(typed)).toBeUndefined();
				return { value: typed };
			},
			async runLive<T>(o: { go: (signal: AbortSignal) => Promise<T> }) {
				lives++;
				return {
					outcome: await o.go(new AbortController().signal),
					interrupted: false,
				};
			},
		} as unknown as Rich;
		const s = new Session(io, "en", "rich", 3, false, rich);
		const code = await run(
			s,
			{ target: file, pipe: "approval" },
			{ input: '{"amount":30}' },
		);
		expect(code).toBe(0);
		expect(details).toHaveLength(2);
		expect(strip(details[0]?.join("\n") ?? "")).not.toContain("✗");
		expect(strip(details[1]?.join("\n") ?? "")).toContain(
			"✗ approved must be a boolean",
		);
		expect(lives).toBe(3);
		const text = strip(out.join("\n"));
		expect(text).toContain("approved must be a boolean");
		expect(text).toContain('"refunded"');
	});

	test("RunScreen draws nothing when the run ended without a view", async () => {
		const s = new Session(
			{
				out() {},
				err() {},
				raw() {},
				isTTY: true,
				cwd: "",
				tmpdir: "",
				open() {},
			},
			"en",
			"rich",
			3,
		);
		const ui = render(
			<RunScreen
				s={s}
				description={fixtures.approval.describe()}
				view={() => undefined}
				done={Promise.resolve()}
				onInterrupt={() => {}}
			/>,
		);
		await tick();
		await tick();
		expect(strip(ui.lastFrame() ?? "").trim()).toBe("");
		ui.unmount();
	});
});

describe("the home screen's scan", () => {
	const repo = join(import.meta.dir, "../../..");
	test("a pipe written in a template string or a comment is not a pipe", async () => {
		expect(looksLikePipeModule(await Bun.file(file).text())).toBe(true);
		expect(
			looksLikePipeModule(
				'const code = `import { pipe } from "@esteira/core";\nexport const p = pipe("x")({});`;',
			),
		).toBe(false);
		expect(
			looksLikePipeModule(
				'// import { pipe } from "@esteira/core";\n// export const p = pipe("x")({});',
			),
		).toBe(false);
		expect(
			looksLikePipeModule(
				'import { pipe } from "@esteira/core";\nexport const flow = pipe<number>("flow")({ a: (s) => s.input });',
			),
		).toBe(true);
		for (const script of [
			"scripts/tarball-smoke-packages.ts",
			"tests/type-perf/cases.ts",
		])
			expect(
				looksLikePipeModule(await Bun.file(join(repo, script)).text()),
				script,
			).toBe(false);
	});

	test("lists the files that export pipes, never importing them", async () => {
		const found = await pipeFiles(import.meta.dir.replace(/\/src$/, ""));
		expect(found).toContain("src/fixtures.ts");
		expect(found).not.toContain("src/cli.test.ts");
		const root = await pipeFiles(repo);
		expect(root).not.toContain("scripts/tarball-smoke-packages.ts");
		expect(root).not.toContain("tests/type-perf/cases.ts");
	});
});

describe("typing fast", () => {
	const s = new Session(
		{
			out() {},
			err() {},
			raw() {},
			isTTY: true,
			cwd: "",
			tmpdir: "",
			open() {},
		},
		"en",
		"rich",
		3,
	);
	test("keys that arrive together land in order, and a chunk of deletes deletes them all", async () => {
		let answer: unknown = "none";
		const ui = render(
			<Prompt
				s={s}
				title="Path"
				text
				onDone={(a) => {
					answer = a;
				}}
			/>,
		);
		await tick();
		ui.stdin.write("@dados/");
		ui.stdin.write("respostas/");
		ui.stdin.write("nao.json");
		await tick();
		ui.stdin.write("\x7f".repeat(8));
		await tick();
		ui.stdin.write("aprovar.json");
		await tick();
		ui.stdin.write("\r");
		await tick();
		expect(answer).toEqual({ value: "@dados/respostas/aprovar.json" });
		ui.unmount();
	});
});

describe("boxes", () => {
	test("a long error wraps inside the terminal", () => {
		const lines = box(painter(3), ["word ".repeat(60)], {
			title: "✗ x".repeat(40),
			tone: "error",
			columns: 50,
		});
		for (const line of lines) expect(width(line)).toBeLessThanOrEqual(50);
		expect(lines.length).toBeGreaterThan(4);
	});
});
