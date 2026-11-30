/**
 * Checks what `npm publish` would ship, without publishing: builds dist/, runs `npm pack --dry-run --json`
 * and verifies the file list (only dist/**, README.md, LICENSE, CHANGELOG.md and package.json; no tests,
 * fixtures or .tmp), that every `exports` target is in the tarball, and that the exports of the generated
 * declarations of dist/ equal tests/api/api.snapshot.txt. Layer: tooling (not shipped).
 */
import { join, resolve } from "node:path";
import ts from "typescript-language-service";

const root = resolve(import.meta.dir, "..");
const ALLOWED = [
	/^dist\//,
	/^(README\.md|LICENSE|CHANGELOG\.md|package\.json)$/,
];
const FORBIDDEN = /\.(test|fixtures)\.|(^|\/)(fixtures|\.tmp)(\/|\.)/;

interface Packed {
	size: number;
	unpackedSize: number;
	files: { path: string; size: number }[];
}

const problems: string[] = [];

function run(cmd: string[]): string {
	const out = Bun.spawnSync(cmd, { cwd: root, stderr: "inherit" });
	if (out.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed`);
	return out.stdout.toString();
}

function exportTargets(pkg: { exports: Record<string, unknown> }): string[] {
	const targets: string[] = [];
	const visit = (value: unknown): void => {
		if (typeof value === "string") targets.push(value.replace(/^\.\//, ""));
		else if (value && typeof value === "object")
			for (const inner of Object.values(value)) visit(inner);
	};
	visit(pkg.exports);
	return targets;
}

function checkFiles(packed: Packed, pkg: { exports: Record<string, unknown> }) {
	const paths = new Set(packed.files.map((file) => file.path));
	for (const path of paths) {
		if (!ALLOWED.some((rule) => rule.test(path)))
			problems.push(`unexpected file in the tarball: ${path}`);
		if (FORBIDDEN.test(path))
			problems.push(`test or scratch file shipped: ${path}`);
	}
	for (const required of [
		"README.md",
		"LICENSE",
		"CHANGELOG.md",
		"package.json",
	])
		if (!paths.has(required))
			problems.push(`missing from the tarball: ${required}`);
	for (const target of exportTargets(pkg))
		if (!paths.has(target))
			problems.push(`exports target not in the tarball: ${target}`);
}

/** Exports of an entry's declaration, as the "value Name" / "type Name" lines of the snapshot. */
function declaredExports(
	entries: Record<string, string>,
): Map<string, string[]> {
	const program = ts.createProgram(Object.values(entries), {
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.Preserve,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		noEmit: true,
		strict: true,
		skipLibCheck: true,
		types: [],
	});
	const checker = program.getTypeChecker();
	const result = new Map<string, string[]>();
	for (const [entry, file] of Object.entries(entries)) {
		const source = program.getSourceFile(file);
		const moduleSymbol = source && checker.getSymbolAtLocation(source);
		if (!moduleSymbol) throw new Error(`cannot load ${file}`);
		const lines = checker.getExportsOfModule(moduleSymbol).map((exported) => {
			const symbol =
				exported.flags & ts.SymbolFlags.Alias
					? checker.getAliasedSymbol(exported)
					: exported;
			const kind = symbol.flags & ts.SymbolFlags.Value ? "value" : "type";
			return `${kind} ${exported.name}`;
		});
		result.set(entry, lines.sort());
	}
	return result;
}

function parseSnapshot(text: string): Map<string, string[]> {
	const sections = new Map<string, string[]>();
	for (const block of text.trim().split(/\n\n+/)) {
		const [heading = "", ...lines] = block.split("\n");
		sections.set(heading.replace(/^# /, ""), lines.filter(Boolean).sort());
	}
	return sections;
}

async function checkDeclarations(pkg: {
	exports: Record<string, { types?: string }>;
}) {
	const entries: Record<string, string> = {};
	for (const [key, target] of Object.entries(pkg.exports)) {
		if (typeof target === "object" && target.types)
			entries[key === "." ? "@esteira/core" : `@esteira/core/${key.slice(2)}`] = join(
				root,
				target.types,
			);
	}
	const actual = declaredExports(entries);
	const expected = parseSnapshot(
		await Bun.file(join(root, "tests/api/api.snapshot.txt")).text(),
	);
	for (const entry of new Set([...actual.keys(), ...expected.keys()])) {
		const got = (actual.get(entry) ?? []).join(", ");
		const want = (expected.get(entry) ?? []).join(", ");
		if (got !== want)
			problems.push(
				`dist declarations of "${entry}" differ from api.snapshot.txt:\n  dist: ${got}\n  snapshot: ${want}`,
			);
	}
}

run(["bun", "run", "build"]);
const pkg = await Bun.file(join(root, "package.json")).json();
const [packed] = JSON.parse(
	run(["npm", "pack", "--dry-run", "--json"]),
) as Packed[];
if (!packed) throw new Error("npm pack gave no result");
checkFiles(packed, pkg);
await checkDeclarations(pkg);

if (problems.length > 0) {
	console.error(`pack:check failed:\n- ${problems.join("\n- ")}`);
	process.exit(1);
}
console.log(
	`pack:check ok: ${packed.files.length} files, ${(packed.size / 1024).toFixed(1)} KB packed, ${(packed.unpackedSize / 1024).toFixed(1)} KB unpacked`,
);
