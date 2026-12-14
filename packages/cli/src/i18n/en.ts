/**
 * The English messages of the CLI: the source every other language follows (pt.ts is typed by this one, so a
 * missing message fails the type check). The plain output in English is exactly what the CLI printed before
 * it learned other languages. Layer: cli
 */

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const en = {
	// command line
	unknownCommand: (command: string) => `unknown command "${command}"`,
	unknownFlag: (flag: string) => `unknown option ${flag}`,
	doesNotTake: (command: string, flag: string) =>
		`${command} does not take --${flag}`,
	takenBy: (commands: string) => `taken by: ${commands}`,
	takesArgs: (command: string, what: string, max: number, got: number) =>
		`${command} takes ${what} argument${max === 1 ? "" : "s"}, got ${got}`,
	argRange: (min: number, max: number) => `${min} to ${max}`,
	didYouMean: (what: string) => `did you mean ${what}?`,
	seeHelp: "run esteira --help for the commands and options",
	invalidSpec: "invalid spec",
	badLang: (value: string) => `--lang ${value}: expected en or pt`,
	completionShell: (value: string) =>
		`completion takes zsh, bash or fish, got "${value}"`,
	cancelled: "cancelled",

	// loading
	exportsNoPipe: (target: string) => `${target} exports no pipe`,
	exportsSeveral: (target: string, n: number, names: string) =>
		`${target} exports ${n} pipes; choose one with --pipe (${names})`,
	hasNoPipe: (target: string, name: string, names: string) =>
		`${target} has no pipe "${name}" (${names})`,
	notJSON: (what: string, reason: string) =>
		`${what}: not valid JSON (${reason}); pass JSON or @file.json`,
	cannotReadAs: (what: string, path: string) => `${what}: cannot read ${path}`,
	cannotRead: (file: string) => `cannot read ${file}`,
	notSnapshot: (file: string) =>
		`snapshot: ${file} is not an esteira snapshot (no pipe or trail)`,
	noRegistryExport: (file: string) =>
		`${file} exports no registry (export const registry = { functions, pipes, ... })`,

	// list
	stages: (n: number) => `${n} ${plural(n, "stage", "stages")}`,
	pipeAlias: (name: string) => `(pipe "${name}")`,

	// run and resume
	runNeedsRegistry:
		"running a spec needs its functions: pass --registry <module exporting registry>",
	resumeNeedsRegistry:
		"resuming a spec needs its functions: pass --registry <module exporting registry>",
	resumeNeedsSnapshot: "resume needs --snapshot <file>",
	signalFormat: (value: string) =>
		`--signal ${value}: expected path=json or path=@file`,
	output: "output",
	suspendedWaiting: "suspended, waiting for:",
	saveHint:
		"hint: --save <file> keeps the snapshot; then esteira resume ... --signal <path>=<json>",
	snapshotSaved: (file: string) => `snapshot saved to ${file}`,
	noSnapshot: "no snapshot to save (the run took none)",

	// snapshot
	snapshotHead: (
		pipe: string,
		runId: string,
		version: string,
		format?: string,
	) =>
		`${pipe}  run ${runId}  version ${version}${format ? `  ${format}` : ""}`,
	finished: "finished",
	suspendedAt: (at: string) => `suspended at ${at}`,
	stoppedBefore: (at: string, failed: boolean) =>
		`stopped before ${at}${failed ? " (a node failed)" : ""}`,
	statePaths: (n: number, paths: string) =>
		`state: ${n} paths${n > 0 ? ` (${paths})` : ""}`,
	trail: "trail:",
	drawingNeedsPipe:
		"drawing a snapshot needs its pipe: esteira snapshot <file> <module|spec.json>",
	snapshotOtherPipe: (snapshot: string, pipe: string) =>
		`warning: the snapshot is of "${snapshot}", the pipe is "${pipe}"`,

	// validate
	valid: "valid",
	namesNotChecked:
		"names of functions, codecs and retry conditions not checked: pass --registry",

	// json
	wrote: (file: string) => `wrote ${file}`,
	opening: (file: string) => `opening ${file}`,
	opaque: (path: string, kind: string, why: string) =>
		`opaque: ${path} (${kind}): ${why}`,
	opaqueCount: (n: number) =>
		`${n} node${n === 1 ? " is" : "s are"} opaque: fromJSON refuses this spec`,
	opaqueNoRegistry:
		"no registry: pass --registry <module>, or export a registry from the module, to name its functions",
	why: {
		function: "its function is inline, or the registry does not hold it",
		undo: "its undo is not in the registry, or takes the state (JSON calls an undo with the output and the ctx)",
		selector:
			"its selector is a function: JSON writes it as a path or an expression",
		predicate:
			"its predicate is a function: JSON writes it as a path or an expression",
		map: "its list is a function: JSON writes it as a path or an expression",
		from: "its from is a function: JSON writes it as a template",
		wait: "its data is a function, or its validate is not in the registry",
		codec: "its codec is not in the registry",
		"retry.when": "its retry condition is not in the registry",
		"retry.delay": "its retry delay is a function: JSON takes a number",
		"retry.until":
			"its retry.until is a function: JSON takes a path or an expression over $output",
		capture: "its capture is a function: JSON takes only false",
	} as Record<string, string>,

	// errors
	thrown: "thrown",
	code: "code",
	details: "details",
	at: "at",
	attempt: "attempt",
	phase: "phase",
	root: "(root)",
	undoFailed: "undo failed",
	hint: "hint",
	hints: {
		pickPipe: "add --pipe <name>, or run it in a terminal to pick one",
		registry:
			"a JSON spec runs with the module of its functions: --registry flows.ts",
		typescript:
			"Node cannot load this TypeScript module: run it with Bun, bunx --bun esteira ...",
		notFound: "check the path: it is read from the current directory",
		json: "quote JSON for the shell: --input '{\"id\":1}', or read a file: --input @input.json",
		signalRefused:
			"the wait is still open: nothing ran and the snapshot did not change; answer again",
	},

	// statuses, as the colored tree and the summary show them
	status: {
		pending: "pending",
		running: "running",
		ok: "ok",
		error: "error",
		aborted: "aborted",
		timeout: "timeout",
		skipped: "skipped",
		restored: "restored",
		suspended: "suspended",
		undone: "undone",
	} as Record<string, string>,

	// live run and summary
	elapsed: "elapsed",
	summary: "summary",
	runId: "run",
	took: "took",
	nodes: (n: number) => `${n} ${plural(n, "node", "nodes")}`,
	interrupted: "interrupted: the run was aborted",

	// interactive
	pickPipe: "Which pipe?",
	pickTarget: "Which module or spec?",
	pickAction: "What now?",
	filter: "type to filter",
	keysSelect: "↑↓ move · enter choose · esc cancel",
	keysPrompt: "enter send · esc skip",
	noTargets: "no module or spec here exports a pipe",
	typeInput: "type JSON or @file…",
	typeTarget: "Path of a module or spec (empty to quit)",
	answerWait: (path: string) => `Answer the wait "${path}" (JSON or @file)`,
	inputFor: (pipe: string) =>
		`Input of ${pipe} (JSON or @file; empty for none)`,
	waitData: "data",
	runs: "same as",
	actions: {
		tree: "see its tree",
		run: "run it",
		mermaid: "open its diagram in the browser",
		json: "print its JSON spec",
		list: "list its pipes",
	} as Record<string, string>,
	tagline: "typed pipes, seen and debugged from the terminal",

	// help
	help: {
		usage: "usage",
		commands: "commands",
		options: "options",
		groups: {
			choose: "choosing the pipe",
			draw: "drawing (mermaid, run, resume, snapshot)",
			run: "running (run, resume)",
			snapshot: "snapshot",
			json: "json",
			general: "general",
		} as Record<string, string>,
		command: {
			list: "the pipes a module exports (or a spec builds)",
			tree: "the structure as a text tree (every pipe without --pipe)",
			mermaid: "the Mermaid diagram: the code, or --out, --link, --open",
			run: "runs a pipe and draws how it went",
			resume: "resumes a snapshot and draws how it went",
			snapshot: "what a snapshot holds; its tree when the pipe is given",
			validate: "every issue of a JSON spec",
			json: "the JSON spec of a pipe (pipe.toJSON), naming registered functions",
			completion: "the completion script of a shell: zsh, bash or fish",
		} as Record<string, string>,
		flag: {
			pipe: "export name or pipe name (needed when a module exports several)",
			registry:
				"for a spec.json: the module that exports its registry; without it a spec can be drawn (functions are stubs) but not run",
			mermaid:
				"print the Mermaid code (run, resume and snapshot paint the status of each node)",
			link: "print a mermaid.live link (the diagram travels in the URL fragment)",
			open: "write an HTML page to the temp dir and open it in the browser",
			out: "write the result to a file (a diagram: .html, .md or the code)",
			input: "the input of the run (run)",
			parent: "the parent state, for a pipe that declares one",
			"run-id": "the run id (run; default cli-<time>)",
			watch: "redraw the tree live while it runs (terminal only)",
			events: "print every event as a JSON line",
			capture: "put inputs and outputs in the events (with --events)",
			save: "write the last snapshot (failed or suspended runs resume from it)",
			"no-output": "do not print the output of a run that finished",
			stack: "print the stack of the error",
			snapshot: "the snapshot to resume (resume)",
			rerun: "run this path again although the snapshot holds it (repeatable)",
			signal:
				"answer a wait, by path or token; path=@file reads a file (repeatable)",
			state: "print the state the snapshot holds",
			strict: "exit 1 when a node is left opaque (a spec fromJSON refuses)",
			plain: "plain text: no colors, no live screen, no questions",
			json: "one JSON document on stdout, for scripts",
			lang: "the language: en or pt (default: the system's, or ESTEIRA_LANG)",
			help: "this help",
		} as Record<string, string>,
		footer: [
			"The module is imported, so its top-level code runs; export the pipes and keep side effects out of it.",
			"Exit codes: 0 ok (a suspended run too), 1 a failed run or an invalid spec, 2 a mistake in the command line.",
		],
	},
};

/** The messages of one language. */
export type Messages = typeof en;
