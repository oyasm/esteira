/**
 * Builds packages/<name>/dist for publishing: tsc emits the JavaScript and the declarations of every module
 * reachable from the entries (src/index.ts, and src/main.ts when the package has a bin), so tests, fixtures
 * and example apps are left out; relative imports get the `.js` Node requires; the LICENSE is copied in.
 * `@esteira/core` and sibling packages resolve to their built declarations, so the root (and the packages a
 * package depends on) are built first. Usage: bun scripts/build-package.ts [name ...] (all, in dependency
 * order, without names). Layer: tooling (not shipped).
 */
import {
	chmodSync,
	copyFileSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

/** The packages, in the order they build (and publish): a package comes after the ones it imports. */
export const PACKAGES = [
	"ui-model",
	"http",
	"otel",
	"codegen",
	"cli",
	"dashboard",
	"editor",
	"mcp",
] as const;

/** Files copied into dist as they are: package -> [source, name in dist]. */
const ASSETS: Record<string, [string, string][]> = {
	editor: [["app/styles.css", "styles.css"]],
};

/** What a package import resolves to while building: the built declarations, never the sources. */
const PATHS = {
	"@esteira/core": ["../../dist/index.d.ts"],
	"@esteira/core/*": ["../../dist/*/index.d.ts"],
	...Object.fromEntries(
		PACKAGES.map((name) => [
			`@esteira/${name}`,
			[`../${name}/dist/index.d.ts`],
		]),
	),
};

const specifier =
	/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])(\.{1,2}(?:\/[^"']*)?)\2/g;

function withExtension(from: string, target: string, ext: string): string {
	if (/\.[cm]?js$/.test(target) || /\.css$/.test(target)) return target;
	const absolute = resolve(dirname(from), target);
	if (existsSync(`${absolute}${ext}`)) return `${target}.js`;
	if (existsSync(join(absolute, `index${ext}`))) return `${target}/index.js`;
	// Not a module of dist: an import written in a comment or in an example (tsc has checked the real ones,
	// and the tarball smoke imports every entry).
	return target;
}

function run(cmd: string[], cwd: string): void {
	const out = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
	if (out.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}`);
}

/** Builds one package; resolves the number of modules written. */
export function buildPackage(name: string): number {
	const dir = join(root, "packages", name);
	const dist = join(dir, "dist");
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
		bin?: Record<string, string>;
	};
	if (!existsSync(join(root, "dist/index.d.ts")))
		run(["bun", "run", "build"], root);
	rmSync(dist, { recursive: true, force: true });

	const entries = ["src/index.ts", ...(pkg.bin ? ["src/main.ts"] : [])];
	const project = join(dir, "tsconfig.build.json");
	const config = {
		extends: "./tsconfig.json",
		compilerOptions: {
			noEmit: false,
			declaration: true,
			stripInternal: true,
			allowImportingTsExtensions: false,
			outDir: "./dist",
			rootDir: "./src",
			paths: PATHS,
		},
		files: entries,
		include: [],
	};
	// Written only when it changes, so a build does not reformat the copy kept in git.
	const current = existsSync(project)
		? readFileSync(project, "utf8")
		: undefined;
	if (
		current === undefined ||
		JSON.stringify(JSON.parse(current)) !== JSON.stringify(config)
	)
		writeFileSync(project, `${JSON.stringify(config, null, "\t")}\n`);
	run([join(root, "node_modules/.bin/tsc"), "-p", project], dir);

	const leaked = [...new Bun.Glob("**/*").scanSync(dist)].filter((file) =>
		/\.test\.|(^|\/)(fixtures|test-[^/]*|[^/]*-fixture)(\/|\.)/.test(file),
	);
	if (leaked.length > 0)
		throw new Error(
			`${name}: dist must not include tests:\n${leaked.join("\n")}`,
		);

	let modules = 0;
	for (const file of new Bun.Glob("**/*.{js,d.ts}").scanSync(dist)) {
		const path = join(dist, file);
		const ext = file.endsWith(".d.ts") ? ".d.ts" : ".js";
		const source = readFileSync(path, "utf8");
		let fixed = source.replace(
			specifier,
			(_, head: string, quote: string, target: string) =>
				`${head}${quote}${withExtension(path, target, ext)}${quote}`,
		);
		if (ext === ".js") {
			modules++;
			// The bin runs on Node (and on Bun through it): the sources say bun, to run TypeScript directly.
			fixed = fixed.replace(/^#!.*\n/, "#!/usr/bin/env node\n");
		}
		if (fixed !== source) writeFileSync(path, fixed);
	}
	for (const target of Object.values(pkg.bin ?? {})) {
		const bin = join(dir, target);
		if (!existsSync(bin))
			throw new Error(`${name}: bin ${target} was not built`);
		chmodSync(bin, 0o755);
	}
	for (const [from, to] of ASSETS[name] ?? [])
		copyFileSync(join(dir, from), join(dist, to));
	copyFileSync(join(root, "LICENSE"), join(dir, "LICENSE"));
	return modules;
}

if (import.meta.main) {
	const names = process.argv.slice(2);
	for (const name of names.length > 0 ? names : PACKAGES) {
		const modules = buildPackage(name);
		console.log(`packages/${name}/dist: ${modules} modules`);
	}
}
