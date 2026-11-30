/**
 * Checks what `npm publish` would ship for every packages/*, without publishing: builds the root and each
 * package, runs `npm pack --dry-run --json` in it and verifies the file list (only dist/**, README.md, LICENSE
 * and package.json; no tests or fixtures), that every `exports` and `bin` target is in the tarball, that the
 * package is public with a real version and a real range on @esteira/core, and that the exports of its built
 * declarations equal packages/<name>/api.snapshot.txt (--update writes the snapshots).
 * Layer: tooling (not shipped).
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript-language-service";
import { buildPackage, PACKAGES } from "./build-package";

const root = resolve(import.meta.dir, "..");
const update = process.argv.includes("--update");
const ALLOWED = [/^dist\//, /^(README\.md|LICENSE|package\.json)$/];
const FORBIDDEN = /\.(test|fixtures)\.|(^|\/)(fixtures|\.tmp|app)(\/|\.)/;

interface Packed {
	size: number;
	unpackedSize: number;
	files: { path: string }[];
}
interface Manifest {
	name: string;
	version: string;
	private?: boolean;
	exports: Record<string, unknown>;
	bin?: Record<string, string>;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

function run(cmd: string[], cwd: string): string {
	const out = Bun.spawnSync(cmd, { cwd, stderr: "inherit" });
	if (out.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}`);
	return out.stdout.toString();
}

function targets(value: unknown, found: string[] = []): string[] {
	if (typeof value === "string") found.push(value.replace(/^\.\//, ""));
	else if (value && typeof value === "object")
		for (const inner of Object.values(value)) targets(inner, found);
	return found;
}

/** The exports of a built entry declaration, as "value Name" / "type Name" lines. */
function declaredExports(file: string): string[] {
	const program = ts.createProgram([file], {
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.Preserve,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		noEmit: true,
		strict: true,
		skipLibCheck: true,
		types: [],
		paths: {
			"@esteira/core": [join(root, "dist/index.d.ts")],
			"@esteira/core/*": [join(root, "dist/*/index.d.ts")],
			...Object.fromEntries(
				PACKAGES.map((name) => [
					`@esteira/${name}`,
					[join(root, "packages", name, "dist/index.d.ts")],
				]),
			),
		},
	});
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(file);
	const moduleSymbol = source && checker.getSymbolAtLocation(source);
	if (!moduleSymbol) throw new Error(`cannot load ${file}`);
	return checker
		.getExportsOfModule(moduleSymbol)
		.map((exported) => {
			const symbol =
				exported.flags & ts.SymbolFlags.Alias
					? checker.getAliasedSymbol(exported)
					: exported;
			return `${symbol.flags & ts.SymbolFlags.Value ? "value" : "type"} ${exported.name}`;
		})
		.sort();
}

const REAL_RANGE = /^[\^~]?\d+\.\d+\.\d+/;

async function check(name: string): Promise<string[]> {
	const dir = join(root, "packages", name);
	const problems: string[] = [];
	buildPackage(name);
	const pkg = (await Bun.file(join(dir, "package.json")).json()) as Manifest;
	const [packed] = JSON.parse(
		run(["npm", "pack", "--dry-run", "--json"], dir),
	) as Packed[];
	if (!packed) throw new Error(`${name}: npm pack gave no result`);
	const paths = new Set(packed.files.map((file) => file.path));

	for (const path of paths) {
		if (!ALLOWED.some((rule) => rule.test(path)))
			problems.push(`unexpected file in the tarball: ${path}`);
		if (FORBIDDEN.test(path))
			problems.push(`test or scratch file shipped: ${path}`);
	}
	for (const required of ["README.md", "LICENSE", "package.json"])
		if (!paths.has(required))
			problems.push(`missing from the tarball: ${required}`);
	for (const target of [...targets(pkg.exports), ...targets(pkg.bin)])
		if (!paths.has(target))
			problems.push(`target not in the tarball: ${target}`);

	if (pkg.private) problems.push('"private": true');
	if (!/^\d+\.\d+\.\d+/.test(pkg.version) || pkg.version === "0.0.0")
		problems.push(`version ${pkg.version}`);
	for (const [dep, range] of Object.entries({
		...pkg.dependencies,
		...pkg.peerDependencies,
	}))
		if (dep.startsWith("@esteira/") && !REAL_RANGE.test(range))
			problems.push(
				`${dep} has the range "${range}": npm publishes it as written`,
			);

	const lines = declaredExports(join(dir, "dist/index.d.ts"));
	const snapshot = join(dir, "api.snapshot.txt");
	const text = `# ${pkg.name}\n${lines.join("\n")}\n`;
	if (update) await Bun.write(snapshot, text);
	else if (!existsSync(snapshot))
		problems.push("no api.snapshot.txt (run with --update to write it)");
	else if ((await Bun.file(snapshot).text()) !== text)
		problems.push(
			`the exports of dist/index.d.ts differ from api.snapshot.txt:\n${text}`,
		);

	if (problems.length === 0)
		console.log(
			`${pkg.name}@${pkg.version}: ${paths.size} files, ${(packed.size / 1024).toFixed(1)} KB packed`,
		);
	return problems.map((problem) => `${pkg.name}: ${problem}`);
}

run(["bun", "run", "build"], root);
const problems: string[] = [];
for (const name of PACKAGES) problems.push(...(await check(name)));
if (problems.length > 0) {
	console.error(`pack:check:packages failed:\n- ${problems.join("\n- ")}`);
	process.exit(1);
}
console.log("pack:check:packages ok");
