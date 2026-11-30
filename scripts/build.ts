/**
 * Builds dist/: every module of src becomes one module of dist at the same path, transpiled and not bundled,
 * next to the declaration tsc writes for it. Tests and test fixtures (*.fixtures.ts) are left out. Sources import without an extension, as
 * `bundler` resolution allows; relative imports in the JavaScript and in the declarations get the `.js`
 * (or `/index.js`) that Node requires. Every `exports` entry of package.json is checked: an entry whose
 * source exists must be built; an entry whose source does not exist yet is skipped with a warning.
 */
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const src = join(root, "src");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });

const files = [...new Bun.Glob("**/*.ts").scanSync(src)]
	.filter((file) => !/(\.(test|fixtures|d)|(^|\/)fixtures)\.ts$/.test(file))
	.sort();

const transpiler = new Bun.Transpiler({ loader: "ts", target: "node" });
const specifier =
	/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])(\.{1,2}(?:\/[^"']*)?)\2/g;

function withExtension(from: string, target: string, ext: string): string {
	if (/\.[cm]?js$/.test(target)) return target;
	const absolute = resolve(dirname(from), target);
	if (existsSync(`${absolute}${ext}`)) return `${target}.js`;
	if (existsSync(join(absolute, `index${ext}`))) return `${target}/index.js`;
	throw new Error(`${from}: cannot resolve "${target}"`);
}

let bytes = 0;
for (const file of files) {
	const path = join(src, file);
	const code = transpiler
		.transformSync(await Bun.file(path).text())
		.replace(
			specifier,
			(_, head: string, quote: string, target: string) =>
				`${head}${quote}${withExtension(path, target, ".ts")}${quote}`,
		);
	await Bun.write(join(dist, file.replace(/\.ts$/, ".js")), code);
	bytes += code.length;
}

const tsc = Bun.spawnSync(
	[
		join(root, "node_modules/.bin/tsc"),
		"-p",
		join(root, "tsconfig.build.json"),
	],
	{
		cwd: root,
		stdout: "inherit",
		stderr: "inherit",
	},
);
if (tsc.exitCode !== 0) {
	console.error("tsc failed to emit the declarations");
	process.exit(1);
}

const leaked = [...new Bun.Glob("**/*.{test,fixtures}.*").scanSync(dist)];
if (leaked.length > 0) {
	console.error(`dist must not include tests:\n${leaked.join("\n")}`);
	process.exit(1);
}
const dtsSpecifier = /(\bfrom\s+|\bimport\(\s*)(["'])(\.{1,2}(?:\/[^"']*)?)\2/g;
for (const file of new Bun.Glob("**/*.d.ts").scanSync(dist)) {
	const path = join(dist, file);
	const source = await Bun.file(path).text();
	const fixed = source.replace(
		dtsSpecifier,
		(_, head: string, quote: string, target: string) =>
			`${head}${quote}${withExtension(path, target, ".d.ts")}${quote}`,
	);
	if (fixed !== source) await Bun.write(path, fixed);
}

const pkg = (await Bun.file(join(root, "package.json")).json()) as {
	exports: Record<string, string | { import?: string }>;
};
for (const [entry, target] of Object.entries(pkg.exports)) {
	const js = typeof target === "string" ? undefined : target.import;
	if (!js?.startsWith("./dist/")) continue;
	const module = js.slice("./dist/".length).replace(/\.js$/, "");
	if (!existsSync(join(src, `${module}.ts`))) {
		console.warn(`skipped "${entry}": src/${module}.ts does not exist yet`);
		continue;
	}
	if (
		!existsSync(join(dist, `${module}.js`)) ||
		!existsSync(join(dist, `${module}.d.ts`))
	) {
		console.error(`dist/${module}.js or its declaration was not built`);
		process.exit(1);
	}
}
console.log(
	`dist: ${files.length} modules, ${(bytes / 1024).toFixed(1)} KB of JavaScript`,
);
