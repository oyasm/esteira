// Repeats the checks of RELATORIO.md that the repo scripts do not run (bun check and test:type-perf cover the rest).
// Usage, from the repo root:
//   node docs/plans/prova-encadeamento/run.cjs check [file...]  TS 5.9: diagnostics and instantiations of each file
//                                                               (default: src/chain.types.test.ts and src/types.test.ts)
//   node docs/plans/prova-encadeamento/run.cjs strip [file...]  the same with every @ts-expect-error removed: the errors
//                                                               each directive expects, by line
//   node docs/plans/prova-encadeamento/run.cjs dts              emits fixture-dts.ts with TS 5.9 and TS 7 (into a temp dir)
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../../..");
const ts = require(path.join(root, "node_modules/typescript-language-service"));

function repoOptions() {
	const config = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
	return ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
}

function check(file, strip) {
	const target = path.resolve(root, file);
	const options = { ...repoOptions(), noEmit: true };
	const host = ts.createCompilerHost(options);
	const read = host.getSourceFile;
	host.getSourceFile = (name, language, ...rest) =>
		strip && path.resolve(name) === target
			? ts.createSourceFile(name, ts.sys.readFile(name).replace(/\/\/ @ts-expect-error.*$/gm, "//"), language)
			: read.call(host, name, language, ...rest);
	const program = ts.createProgram([target], options, host);
	const start = performance.now();
	const diagnostics = ts.getPreEmitDiagnostics(program).filter((d) => d.file && path.resolve(d.file.fileName) === target);
	return {
		file,
		version: ts.version,
		instantiations: program.getTypeChecker().getInstantiationCount(),
		ms: Math.round(performance.now() - start),
		diagnostics: diagnostics.map((d) => {
			const { line } = d.file.getLineAndCharacterOfPosition(d.start);
			return `${line + 1}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 160)}`;
		}),
	};
}

function dts() {
	const out = fs.mkdtempSync(path.join(os.tmpdir(), "esteira-dts-"));
	const options = {
		strict: true,
		noUncheckedIndexedAccess: true,
		skipLibCheck: true,
		target: "esnext",
		module: "esnext",
		moduleResolution: "bundler",
		lib: ["esnext", "dom"],
		types: [],
		declaration: true,
		emitDeclarationOnly: true,
		rootDir: "/",
		paths: { "@esteira/core": [path.join(root, "src/index.ts")] },
	};
	const fixture = path.join(__dirname, "fixture-dts.ts");
	const parsed59 = ts.convertCompilerOptionsFromJson({ ...options, outDir: path.join(out, "ts59") }, root).options;
	const program = ts.createProgram([fixture], parsed59);
	const emitted = program.emit();
	const d59 = ts.getPreEmitDiagnostics(program).concat(emitted.diagnostics);
	const project = path.join(out, "tsconfig.json");
	fs.writeFileSync(project, JSON.stringify({ compilerOptions: { ...options, outDir: path.join(out, "ts7") }, files: [fixture] }));
	const ts7 = spawnSync(path.join(root, "node_modules/.bin/tsc"), ["-p", project, "--pretty", "false"], { encoding: "utf8" });
	const emittedFile = (dir) => path.join(out, dir, path.relative("/", fixture).replace(/\.ts$/, ".d.ts"));
	const size = (dir) => (fs.existsSync(emittedFile(dir)) ? fs.statSync(emittedFile(dir)).size : 0);
	return {
		out,
		ts59: { errors: d59.map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 160)}`), bytes: size("ts59") },
		ts7: { errors: ts7.stdout.split("\n").filter((l) => l.includes("error TS")), bytes: size("ts7") },
	};
}

const [mode = "check", ...files] = process.argv.slice(2);
const list = files.length > 0 ? files : ["src/chain.types.test.ts", "src/types.test.ts"];
const result = mode === "dts" ? dts() : list.map((f) => check(f, mode === "strip"));
console.log(JSON.stringify(result, null, 1));
