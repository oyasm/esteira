// Checks one file with TypeScript 5.9 on Node (the runtime of editors) and prints its cost as JSON.
// Usage: node check59.cjs <file> <esteira target>. The file is checked twice and the second, warm check is
// timed, so JIT warm-up is not counted. Instantiations are deterministic.
const ts = require("typescript-language-service");

const [file, target] = process.argv.slice(2);
const options = {
	strict: true,
	noUncheckedIndexedAccess: true,
	skipLibCheck: true,
	noEmit: true,
	types: [],
	target: ts.ScriptTarget.ESNext,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
	paths: { esteira: [target] },
};
const host = ts.createCompilerHost(options);
function check() {
	const program = ts.createProgram([file], options, host);
	const start = performance.now();
	const diagnostics = ts.getPreEmitDiagnostics(program);
	const ms = performance.now() - start;
	return {
		instantiations: program.getTypeChecker().getInstantiationCount(),
		ms,
		errors: diagnostics.map(
			(d) =>
				`TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
		),
	};
}
check();
console.log(JSON.stringify(check()));
