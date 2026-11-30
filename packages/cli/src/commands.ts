/**
 * The commands. Each one gets parsed options and an Io, prints, and resolves its exit code: 0 ok (a
 * suspended run included), 1 a failed run or an invalid spec. Mistakes in the command line throw
 * UsageError (exit 2, printed by cli.ts). Layer: cli
 */
import { writeFile } from "node:fs/promises";
import {
	monitor,
	type RunView,
	renderTree,
	toMermaid,
} from "@esteira/core/observe";
import { validateSpec } from "@esteira/core/spec";
import { type DrawOptions, emitDiagram } from "./draw";
import { formatError, formatWait, toJSON } from "./format";
import { type Io, UsageError } from "./io";
import {
	type LoadedPipe,
	loadRegistry,
	loadTarget,
	pathOf,
	readJSON,
	readSnapshot,
	readSpec,
	type SnapshotData,
	selectPipe,
	stubRegistry,
} from "./load";
import { snapshotStatus, snapshotView } from "./view";

/** Where the pipes come from: a module or a spec, and the registry of a spec. */
export interface Source {
	readonly target: string;
	readonly registry?: string;
	readonly pipe?: string;
}

const countStages = (pipe: LoadedPipe) => pipe.describe().children.length;

/** esteira list: the pipes of a target, one per line. */
export async function list(io: Io, source: Source): Promise<number> {
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	if (loaded.pipes.size === 0)
		throw new UsageError(`${source.target} exports no pipe`);
	for (const [key, p] of loaded.pipes) {
		const alias = key === p.name ? "" : `  (pipe "${p.name}")`;
		io.out(`${key}${alias}  ${p.mode}  ${countStages(p)} stages`);
	}
	return 0;
}

/** esteira tree: the text tree of one pipe, or of every pipe of a module when none is chosen. */
export async function tree(io: Io, source: Source): Promise<number> {
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	const pipes =
		source.pipe === undefined && loaded.pipes.size > 1
			? [...loaded.pipes.values()]
			: [selectPipe(loaded, source.pipe, source.target)];
	io.out(pipes.map((p) => renderTree(p.describe())).join("\n\n"));
	return 0;
}

const withOut = (io: Io, draw: DrawOptions): DrawOptions =>
	draw.out ? { ...draw, out: pathOf(io.cwd, draw.out) } : draw;

/** esteira mermaid: the Mermaid diagram of a pipe; the code by default, or a file, a link, a page. */
export async function mermaid(
	io: Io,
	source: Source,
	draw: DrawOptions,
): Promise<number> {
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	const p = selectPipe(loaded, source.pipe, source.target);
	const description = p.describe();
	const code = toMermaid(description);
	const quiet = draw.out || draw.link || draw.open;
	await emitDiagram(io, p.name, code, renderTree(description), {
		...withOut(io, draw),
		mermaid: draw.mermaid || !quiet,
	});
	return 0;
}

/** Options of run and resume. */
export interface RunFlags extends DrawOptions {
	readonly input?: string;
	readonly parent?: string;
	readonly runId?: string;
	readonly capture?: boolean;
	readonly events?: boolean;
	readonly watch?: boolean;
	readonly save?: string;
	readonly output?: boolean;
	readonly stack?: boolean;
	readonly snapshot?: string;
	readonly rerun?: readonly string[];
	readonly signal?: readonly string[];
}

type Outcome =
	| { status: "ok"; output: unknown }
	| { status: "suspended"; snapshot: SnapshotData; waits: readonly WaitLike[] }
	| { status: "error"; error: unknown; snapshot?: SnapshotData };

interface WaitLike {
	path: string;
	token: string;
	data?: unknown;
	deadline?: number;
}

async function runnable(io: Io, source: Source): Promise<LoadedPipe> {
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	if (loaded.stubbed)
		throw new UsageError(
			`running a spec needs its functions: pass --registry <module exporting registry>`,
		);
	return selectPipe(loaded, source.pipe, source.target);
}

/** Splits "path=json" (or "path=@file") of --signal. */
async function signalsOf(
	io: Io,
	values: readonly string[],
): Promise<Record<string, unknown>> {
	const signals: Record<string, unknown> = {};
	for (const value of values) {
		const at = value.indexOf("=");
		if (at <= 0)
			throw new UsageError(
				`--signal ${value}: expected path=json or path=@file`,
			);
		const key = value.slice(0, at);
		signals[key] = await readJSON(
			io.cwd,
			value.slice(at + 1),
			`--signal ${key}`,
		);
	}
	return signals;
}

const isSuspension = (
	e: unknown,
): e is { details: { snapshot: SnapshotData; waits: WaitLike[] } } =>
	!!e &&
	typeof e === "object" &&
	(e as { name?: unknown }).name === "EsteiraError" &&
	(e as { code?: unknown }).code === "suspended";

/** Runs (or resumes) with a monitor, then prints the tree, the outcome and what the flags ask. */
async function execute(
	io: Io,
	p: LoadedPipe,
	flags: RunFlags,
	go: (options: Record<string, unknown>) => Promise<Outcome>,
	runId: string,
): Promise<number> {
	const live = monitor();
	const description = p.describe();
	let last: SnapshotData | undefined;
	let drawn = 0;
	const draw = () => {
		const text = renderTree(description, live.get(runId));
		if (drawn > 0) io.raw(`\x1b[${drawn}A\x1b[J`);
		io.raw(`${text}\n`);
		drawn = text.split("\n").length;
	};
	const watching = flags.watch === true && io.isTTY && !flags.events;
	const stop = watching ? live.subscribe(draw) : undefined;
	const observers: unknown[] = [live];
	if (flags.events)
		observers.push((event: unknown) => io.out(toJSON(event, false)));
	const options: Record<string, unknown> = {
		observers,
		onSnapshot: (snapshot: SnapshotData) => {
			last = snapshot;
		},
	};
	if (flags.capture) options.capture = true;
	if (flags.parent !== undefined)
		options.parent = await readJSON(io.cwd, flags.parent, "--parent");

	let outcome: Outcome;
	try {
		outcome = await go(options);
	} finally {
		stop?.();
	}
	const view = live.get(runId);
	if (watching) draw();
	else io.out(renderTree(description, view));

	const snapshot = outcome.status === "ok" ? last : (outcome.snapshot ?? last);
	if (outcome.status === "ok") {
		if (flags.output !== false) io.out(`output: ${toJSON(outcome.output)}`);
	} else if (outcome.status === "suspended") {
		io.out("suspended, waiting for:");
		for (const wait of outcome.waits) io.out(`  ${formatWait(wait)}`);
		if (!flags.save)
			io.err(
				"hint: --save <file> keeps the snapshot; then esteira resume ... --signal <path>=<json>",
			);
	} else {
		for (const line of formatError(outcome.error, flags.stack)) io.out(line);
	}
	if (flags.save) {
		if (snapshot) {
			const file = pathOf(io.cwd, flags.save);
			await writeFile(file, `${toJSON(snapshot)}\n`);
			io.err(`snapshot saved to ${file}`);
		} else io.err("no snapshot to save (the run took none)");
	}
	await drawRun(io, p.name, description, view, flags);
	return outcome.status === "error" ? 1 : 0;
}

async function drawRun(
	io: Io,
	title: string,
	description: ReturnType<LoadedPipe["describe"]>,
	view: RunView | undefined,
	flags: DrawOptions,
): Promise<void> {
	if (!flags.mermaid && !flags.link && !flags.open && !flags.out) return;
	await emitDiagram(
		io,
		title,
		toMermaid(description, view),
		renderTree(description, view),
		withOut(io, flags),
	);
}

/** Calls start or resume, sync or async, and turns a suspension or an error into an outcome. */
async function settle(call: () => unknown): Promise<Outcome> {
	try {
		const value = await call();
		return value as Outcome;
	} catch (error) {
		if (isSuspension(error))
			return {
				status: "suspended",
				snapshot: error.details.snapshot,
				waits: error.details.waits,
			};
		return { status: "error", error };
	}
}

/** esteira run: runs a pipe with an input and shows how it went. */
export async function run(
	io: Io,
	source: Source,
	flags: RunFlags,
): Promise<number> {
	const p = await runnable(io, source);
	const input =
		flags.input === undefined
			? undefined
			: await readJSON(io.cwd, flags.input, "--input");
	const runId = flags.runId ?? `cli-${Date.now().toString(36)}`;
	return execute(
		io,
		p,
		flags,
		(options) => settle(() => p.start(input, { ...options, runId })),
		runId,
	);
}

/** esteira resume: resumes a snapshot (with --rerun and --signal) and shows how it went. */
export async function resume(
	io: Io,
	source: Source,
	flags: RunFlags,
): Promise<number> {
	if (!flags.snapshot) throw new UsageError("resume needs --snapshot <file>");
	const snapshot = await readSnapshot(io.cwd, flags.snapshot);
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	if (loaded.stubbed)
		throw new UsageError(
			`resuming a spec needs its functions: pass --registry <module exporting registry>`,
		);
	const p = selectPipe(
		loaded,
		source.pipe ?? (loaded.pipes.size > 1 ? snapshot.pipe : undefined),
		source.target,
	);
	const extra: Record<string, unknown> = {};
	if (flags.rerun && flags.rerun.length > 0) extra.rerun = flags.rerun;
	if (flags.signal && flags.signal.length > 0)
		extra.signals = await signalsOf(io, flags.signal);
	return execute(
		io,
		p,
		flags,
		(options) =>
			settle(async () => ({
				status: "ok",
				output: await p.resume(snapshot, { ...options, ...extra }),
			})),
		snapshot.runId,
	);
}

/** esteira snapshot: what a snapshot holds, and its tree when the pipe is given. */
export async function inspect(
	io: Io,
	file: string,
	source: Partial<Source>,
	flags: DrawOptions & { state?: boolean },
): Promise<number> {
	const snapshot = await readSnapshot(io.cwd, file);
	const status = snapshotStatus(snapshot);
	io.out(
		`${snapshot.pipe}  run ${snapshot.runId}  version ${snapshot.version}${snapshot.format ? `  ${snapshot.format}` : ""}`,
	);
	io.out(
		status === "ok"
			? "finished"
			: status === "suspended"
				? `suspended at ${snapshot.at}`
				: `stopped before ${snapshot.at}${status === "error" ? " (a node failed)" : ""}`,
	);
	for (const [path, wait] of Object.entries(snapshot.suspended ?? {}))
		io.out(`  ${formatWait({ ...(wait as Omit<WaitLike, "path">), path })}`);
	const paths = Object.keys(snapshot.state);
	io.out(
		`state: ${paths.length} paths${paths.length > 0 ? ` (${paths.join(", ")})` : ""}`,
	);
	if (flags.state) io.out(toJSON(snapshot.state));

	if (!source.target) {
		io.out("trail:");
		for (const e of snapshot.trail)
			io.out(
				`  ${e.path}  ${e.status}  ${e.duration}ms${e.attempts > 1 ? `  attempts=${e.attempts}` : ""}${e.choice ? `  → ${e.choice}` : ""}`,
			);
		if (flags.mermaid || flags.link || flags.open || flags.out)
			throw new UsageError(
				"drawing a snapshot needs its pipe: esteira snapshot <file> <module|spec.json>",
			);
		return 0;
	}
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	const p = selectPipe(
		loaded,
		source.pipe ?? (loaded.pipes.size > 1 ? snapshot.pipe : undefined),
		source.target,
	);
	if (p.name !== snapshot.pipe)
		io.err(
			`warning: the snapshot is of "${snapshot.pipe}", the pipe is "${p.name}"`,
		);
	const description = p.describe();
	const view = snapshotView(description, snapshot);
	io.out(renderTree(description, view));
	await drawRun(io, p.name, description, view, flags);
	return 0;
}

/** esteira validate: every issue of a spec; names are checked only against a real registry. */
export async function validate(
	io: Io,
	file: string,
	registryFile?: string,
): Promise<number> {
	const spec = await readSpec(io.cwd, file);
	const registry = registryFile
		? await loadRegistry(io.cwd, registryFile)
		: stubRegistry();
	const issues = validateSpec(spec, registry);
	for (const issue of issues)
		io.out(`✗ ${issue.pointer || "/"}  ${issue.code}  ${issue.message}`);
	if (issues.length === 0) io.out("✓ valid");
	if (!registryFile)
		io.err(
			"names of functions, codecs and retry conditions not checked: pass --registry",
		);
	return issues.length === 0 ? 0 : 1;
}

interface Opaque {
	readonly path: string;
	readonly kind: string;
	readonly reason: string;
}

/** Every { opaque, path, reason } node of a spec, in spec order. */
function opaqueNodes(value: unknown, found: Opaque[] = []): Opaque[] {
	if (Array.isArray(value)) for (const item of value) opaqueNodes(item, found);
	else if (value !== null && typeof value === "object") {
		const node = value as Record<string, unknown>;
		if (typeof node.opaque === "string" && typeof node.reason === "string")
			found.push({
				path: String(node.path ?? ""),
				kind: node.opaque,
				reason: node.reason,
			});
		else for (const inner of Object.values(node)) opaqueNodes(inner, found);
	}
	return found;
}

/** Why toJSON left a node opaque, in words, by its reason. */
const WHY: Record<string, string> = {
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
	capture: "its capture is a function: JSON takes only false",
};

/**
 * esteira json: the JSON spec of a pipe (pipe.toJSON), with the functions of a registry written by name:
 * --registry, or the `registry` export of the module. Lists the nodes left opaque; --strict exits 1 for them.
 */
export async function json(
	io: Io,
	source: Source,
	flags: { out?: string; strict?: boolean },
): Promise<number> {
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	const p = selectPipe(loaded, source.pipe, source.target);
	const registry = source.registry
		? await loadRegistry(io.cwd, source.registry)
		: loaded.registry;
	const spec = p.toJSON(registry ? { registry } : undefined);
	const text = toJSON(spec);
	if (flags.out) {
		const file = pathOf(io.cwd, flags.out);
		await writeFile(file, `${text}\n`);
		io.err(`wrote ${file}`);
	} else io.out(text);
	const opaque = opaqueNodes(spec);
	for (const node of opaque)
		io.err(
			`opaque: ${node.path} (${node.kind}): ${WHY[node.reason] ?? node.reason}`,
		);
	if (opaque.length > 0) {
		io.err(
			`${opaque.length} node${opaque.length === 1 ? " is" : "s are"} opaque: pipe.fromJSON refuses this spec`,
		);
		if (!registry)
			io.err(
				"no registry: pass --registry <module>, or export a registry from the module, to name its functions",
			);
	}
	return flags.strict && opaque.length > 0 ? 1 : 0;
}
