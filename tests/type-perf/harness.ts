/**
 * Measures the type cost of code written against esteira, with the two compilers the project supports:
 * TypeScript 5.9 through its API (`typescript-language-service`) and TypeScript 7 (`tsc` with
 * `--extendedDiagnostics`). Run through `bun run test:type-perf`, which builds dist/ first.
 *
 * - `source` resolves "@esteira/core" to source-entry.ts (pipe, codec and the public types as .ts): the check
 *   includes the library's own declaration modules, as for contributors, but not the runtime modules.
 * - `package` resolves "@esteira/core" to dist/index.d.ts with skipLibCheck: what a consumer pays.
 *
 * Instantiations are deterministic; times are indicative.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Mode = "source" | "package";

const root = join(import.meta.dir, "../..");
const tmp = join(import.meta.dir, ".tmp");

const target = (mode: Mode) =>
	mode === "source"
		? join(import.meta.dir, "source-entry.ts")
		: join(root, "dist/index.d.ts");

const base = {
	strict: true,
	noUncheckedIndexedAccess: true,
	skipLibCheck: true,
	noEmit: true,
	types: [] as string[],
};

export interface Cost {
	/** TS 5.9 only: the target file is among the source files of the program (the mapping took effect). */
	readonly resolved?: boolean;
	readonly instantiations: number;
	/** Time of the check (indicative); TS 5.9: a warm second check on Node. */
	readonly ms: number;
	readonly errors: readonly string[];
}

/** Writes the case to tests/type-perf/.tmp and checks it with TypeScript 5.9 on Node (see check59.cjs). */
export function measure59(name: string, code: string, mode: Mode): Cost {
	const file = write(name, code);
	const run = Bun.spawnSync(
		["node", join(import.meta.dir, "check59.cjs"), file, target(mode)],
		{ cwd: root },
	);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return JSON.parse(run.stdout.toString()) as Cost;
}

function write(name: string, code: string): string {
	mkdirSync(tmp, { recursive: true });
	const file = join(tmp, `${name.replaceAll(" ", "-")}.ts`);
	writeFileSync(file, code);
	return file;
}

/** Checks the case with TypeScript 7 (`tsc --extendedDiagnostics`). */
export function measure7(name: string, code: string, mode: Mode): Cost {
	const file = write(name, code);
	const project = join(
		tmp,
		`tsconfig.${name.replaceAll(" ", "-")}.${mode}.json`,
	);
	writeFileSync(
		project,
		JSON.stringify({
			compilerOptions: {
				...base,
				target: "esnext",
				module: "esnext",
				moduleResolution: "bundler",
				lib: ["esnext", "dom"],
				paths: { "@esteira/core": [target(mode)] },
			},
			files: [file],
		}),
	);
	const run = Bun.spawnSync(
		[
			join(root, "node_modules/.bin/tsc"),
			"-p",
			project,
			"--extendedDiagnostics",
			"--pretty",
			"false",
		],
		{
			cwd: root,
		},
	);
	const out = run.stdout.toString();
	const instantiations = Number(
		/Instantiations:\s+(\d+)/.exec(out)?.[1] ?? Number.NaN,
	);
	const seconds = Number(
		/Check time:\s+([\d.]+)s/.exec(out)?.[1] ?? Number.NaN,
	);
	return {
		instantiations,
		ms: seconds * 1000,
		errors: out.split("\n").filter((line) => line.includes("error TS")),
	};
}
