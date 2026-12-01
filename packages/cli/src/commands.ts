/**
 * The commands. Each one gets a Session (the Io, the language, the mode) and parsed options, prints, and
 * resolves its exit code: 0 ok (a suspended run included), 1 a failed run or an invalid spec. Mistakes in the
 * command line throw UsageError (exit 2, printed by cli.ts). In an interactive terminal a missing --pipe is
 * picked from a list, a run is drawn live and a wait is answered at a prompt. Layer: cli
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { failureOf } from "@esteira/core";
import {
	monitor,
	type RunView,
	renderTree,
	toMermaid,
} from "@esteira/core/observe";
import { validateSpec } from "@esteira/core/spec";
import { type DrawOptions, emitDiagram } from "./draw";
import { formatWait, toJSON } from "./format";
import { UsageError } from "./io";
import {
	type Loaded,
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
import { countStatuses, type Session, summaryLine } from "./session";
import { snapshotStatus, snapshotView } from "./view";

/** Where the pipes come from: a module or a spec, and the registry of a spec. */
export interface Source {
	readonly target: string;
	readonly registry?: string;
	readonly pipe?: string;
}

const countStages = (pipe: LoadedPipe) => pipe.describe().children.length;

/** The pipe a command works on: --pipe, the only one, or (in an interactive terminal) the one picked. */
export async function choosePipe(
	s: Session,
	loaded: Loaded,
	name: string | undefined,
	target: string,
): Promise<LoadedPipe> {
	const rich =
		name === undefined && loaded.pipes.size > 1 ? s.rich() : undefined;
	if (!rich) return selectPipe(loaded, name, target);
	const picked = await (await rich).select(
		s.m.pickPipe,
		[...loaded.pipes].map(([key, p]) => ({
			value: key,
			label: key,
			hint: `${p.mode} · ${s.m.stages(countStages(p))}`,
		})),
	);
	if (picked === undefined) throw new UsageError((m) => m.cancelled);
	return selectPipe(loaded, picked, target);
}

/** esteira list: the pipes of a target, one per line. */
export async function list(s: Session, source: Source): Promise<number> {
	const loaded = await loadTarget(s.io.cwd, source.target, source.registry);
	if (loaded.pipes.size === 0)
		throw new UsageError((m) => m.exportsNoPipe(source.target));
	if (s.json) {
		s.io.out(
			toJSON(
				[...loaded.pipes].map(([key, p]) => ({
					key,
					name: p.name,
					mode: p.mode,
					stages: countStages(p),
				})),
			),
		);
		return 0;
	}
	const p = s.paint;
	const keys = [...loaded.pipes.keys()];
	const pad = s.classic ? 0 : Math.max(...keys.map((k) => k.length));
	for (const [key, pipe] of loaded.pipes) {
		const alias = key === pipe.name ? "" : `  ${s.m.pipeAlias(pipe.name)}`;
		const stages = s.m.stages(countStages(pipe));
		if (s.classic) s.io.out(`${key}${alias}  ${pipe.mode}  ${stages}`);
		else
			s.io.out(
				`${p.tone("accent", "◆")} ${p.bold(key.padEnd(pad))}${p.dim(alias)}  ${p.tone("tag", pipe.mode)}  ${p.tone("muted", stages)}`,
			);
	}
	return 0;
}

/** esteira tree: the text tree of one pipe, or of every pipe of a module when none is chosen. */
export async function tree(s: Session, source: Source): Promise<number> {
	const loaded = await loadTarget(s.io.cwd, source.target, source.registry);
	const pipes =
		source.pipe === undefined && loaded.pipes.size > 1
			? [...loaded.pipes.values()]
			: [selectPipe(loaded, source.pipe, source.target)];
	if (s.json) {
		s.io.out(toJSON(pipes.map((p) => p.describe())));
		return 0;
	}
	s.io.out(pipes.map((p) => s.tree(renderTree(p.describe()))).join("\n\n"));
	return 0;
}

const withOut = (s: Session, draw: DrawOptions): DrawOptions =>
	draw.out ? { ...draw, out: pathOf(s.io.cwd, draw.out) } : draw;

const said = (s: Session) => ({
	wrote: (file: string) => s.note(s.m.wrote(file)),
	opening: (file: string) => s.note(s.m.opening(file)),
});

/** esteira mermaid: the Mermaid diagram of a pipe; the code by default, or a file, a link, a page. */
export async function mermaid(
	s: Session,
	source: Source,
	draw: DrawOptions,
): Promise<number> {
	const loaded = await loadTarget(s.io.cwd, source.target, source.registry);
	const p = await choosePipe(s, loaded, source.pipe, source.target);
	const description = p.describe();
	const code = toMermaid(description);
	const quiet = draw.out || draw.link || draw.open;
	await emitDiagram(
		s.io,
		p.name,
		code,
		renderTree(description),
		{ ...withOut(s, draw), mermaid: draw.mermaid || !quiet },
		said(s),
	);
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

async function runnable(s: Session, source: Source): Promise<LoadedPipe> {
	const loaded = await loadTarget(s.io.cwd, source.target, source.registry);
	if (loaded.stubbed)
		throw new UsageError((m) => m.runNeedsRegistry, undefined, "registry");
	return choosePipe(s, loaded, source.pipe, source.target);
}

/** Splits "path=json" (or "path=@file") of --signal. */
async function signalsOf(
	s: Session,
	values: readonly string[],
): Promise<Record<string, unknown>> {
	const signals: Record<string, unknown> = {};
	for (const value of values) {
		const at = value.indexOf("=");
		if (at <= 0) throw new UsageError((m) => m.signalFormat(value));
		const key = value.slice(0, at);
		signals[key] = await readJSON(
			s.io.cwd,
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

type Go = (options: Record<string, unknown>) => Promise<Outcome>;

/** A suspended snapshot being resumed, and the waits it is waiting on. */
interface Waiting {
	readonly snapshot: SnapshotData;
	readonly waits: readonly WaitLike[];
}

/** A payload refused by the validate of its wait: nothing ran and the snapshot is still valid. */
interface Refusal {
	readonly path: string;
	readonly message: string;
}

/** The refusal behind a failed outcome, when the validate of a wait refused a signal (phase "signal"). */
function refusalOf(outcome: Outcome): Refusal | undefined {
	if (outcome.status !== "error") return undefined;
	const where = failureOf(outcome.error);
	if (where?.phase !== "signal") return undefined;
	const e = outcome.error as { message?: unknown } | null;
	return {
		path: where.path,
		message: typeof e?.message === "string" ? e.message : String(outcome.error),
	};
}

/** The waits of a suspended snapshot, as a suspension lists them. */
const waitsOf = (snapshot: SnapshotData): WaitLike[] =>
	Object.entries(snapshot.suspended ?? {}).map(([path, wait]) => ({
		...(wait as Omit<WaitLike, "path">),
		path,
	}));

/**
 * Runs (or resumes) with a monitor, then prints the tree, the outcome and what the flags ask. waiting is the
 * suspended snapshot being resumed: when a signal is refused it is the snapshot kept, and in an interactive
 * terminal its waits are asked again.
 */
async function execute(
	s: Session,
	p: LoadedPipe,
	flags: RunFlags,
	go: Go,
	runId: string,
	waiting?: Waiting,
): Promise<number> {
	const { io } = s;
	const live = monitor();
	const description = p.describe();
	let last: SnapshotData | undefined;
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
	let view: RunView | undefined;
	const rich = !flags.events && !s.json ? s.rich() : undefined;
	if (rich) {
		const result = await (await rich).runLive({
			description,
			monitor: live,
			runId,
			view: () => live.get(runId),
			go: (signal) => go({ ...options, signal }),
		});
		outcome = result.outcome;
		view = live.get(runId);
		if (result.interrupted) s.note(s.m.interrupted);
	} else {
		let drawn = 0;
		const draw = () => {
			const text = s.tree(renderTree(description, live.get(runId)));
			if (drawn > 0) io.raw(`\x1b[${drawn}A\x1b[J`);
			io.raw(`${text}\n`);
			drawn = text.split("\n").length;
		};
		const watching =
			flags.watch === true && io.isTTY && !flags.events && !s.json;
		const stop = watching ? live.subscribe(draw) : undefined;
		try {
			outcome = await go(options);
		} finally {
			stop?.();
		}
		view = live.get(runId);
		if (!s.json && !refusalOf(outcome)) {
			if (watching) draw();
			else io.out(s.tree(renderTree(description, view)));
			if (!s.classic) io.out(summaryLine(s, view));
		}
	}

	const refusal = refusalOf(outcome);
	const snapshot =
		outcome.status === "ok"
			? last
			: (outcome.snapshot ?? (refusal ? waiting?.snapshot : undefined) ?? last);
	let saved: string | undefined;
	if (flags.save && snapshot) {
		saved = pathOf(io.cwd, flags.save);
		await writeFile(saved, `${toJSON(snapshot)}\n`);
	}

	if (s.json) {
		io.out(toJSON(jsonOutcome(outcome, view, runId, saved)));
		return outcome.status === "error" ? 1 : 0;
	}

	if (outcome.status === "ok") {
		if (flags.output !== false)
			io.out(
				`${s.label(`${s.m.output}:`)} ${s.highlight(toJSON(outcome.output))}`,
			);
	} else if (outcome.status === "suspended") {
		io.out(s.label(s.m.suspendedWaiting));
		for (const wait of outcome.waits)
			io.out(`  ${paintWait(s, formatWait(wait))}`);
	} else {
		for (const line of s.error(outcome.error, flags.stack)) io.out(line);
	}
	if (flags.save) {
		if (saved) s.note(s.m.snapshotSaved(saved));
		else s.note(s.m.noSnapshot);
	}
	if (!refusal) await drawRun(s, p.name, description, view, flags);

	if (outcome.status === "suspended")
		return askAndResume(s, p, flags, {
			snapshot: outcome.snapshot,
			waits: outcome.waits,
		});
	if (refusal && waiting && s.rich())
		return askAndResume(s, p, flags, waiting, refusal);
	return outcome.status === "error" ? 1 : 0;
}

/**
 * In an interactive terminal, asks a payload for each wait and resumes with them (a refused one is asked
 * again, its error under the field); 0 when nothing is answered, the run staying suspended.
 */
async function askAndResume(
	s: Session,
	p: LoadedPipe,
	flags: RunFlags,
	waiting: Waiting,
	refusal?: Refusal,
): Promise<number> {
	const answered = await answerWaits(s, waiting.waits, refusal);
	if (answered)
		return execute(
			s,
			p,
			flags,
			(options) =>
				settle(async () => ({
					status: "ok",
					output: await p.resume(waiting.snapshot, {
						...options,
						signals: answered,
					}),
				})),
			waiting.snapshot.runId,
			waiting,
		);
	if (!flags.save) s.note(s.m.saveHint);
	return 0;
}

function paintWait(s: Session, text: string): string {
	if (s.mode === "plain") return text;
	const p = s.paint;
	return text
		.replace(/^⏸ (\S+)/, (_, path: string) =>
			p.tone("suspended", `⏸ ${p.bold(path)}`),
		)
		.replace(/(token|deadline|data)=/g, (_, key: string) =>
			p.tone("muted", `${key}=`),
		);
}

/**
 * In an interactive terminal, asks a JSON payload for each wait; undefined when every one is skipped. A
 * refusal of a previous answer is shown under its wait.
 */
async function answerWaits(
	s: Session,
	waits: readonly WaitLike[],
	refusal?: Refusal,
): Promise<Record<string, unknown> | undefined> {
	const rich = s.rich();
	if (!rich || waits.length === 0) return undefined;
	const ui = await rich;
	const signals: Record<string, unknown> = {};
	for (const wait of waits) {
		// JSON, or @file (read now, so a missing file is said under the field).
		let value: unknown;
		const answer = await ui.prompt(s.m.answerWait(wait.path), {
			text: true,
			detail: [
				...(refusal?.path === wait.path
					? [s.paint.tone("error", `✗ ${refusal.message}`)]
					: []),
				...(wait.data === undefined
					? []
					: [`${s.m.waitData}: ${toJSON(wait.data, false)}`]),
			],
			check: (typed) => {
				const text = String(typed).trim();
				try {
					value = text.startsWith("@")
						? JSON.parse(readFileSync(pathOf(s.io.cwd, text.slice(1)), "utf8"))
						: JSON.parse(text);
					return undefined;
				} catch (error) {
					return (error as Error).message;
				}
			},
		});
		if (answer) signals[wait.path] = value;
	}
	return Object.keys(signals).length > 0 ? signals : undefined;
}

/** The outcome of a run as one JSON document (--json). */
function jsonOutcome(
	outcome: Outcome,
	view: RunView | undefined,
	runId: string,
	saved?: string,
) {
	const base = {
		status: outcome.status,
		runId: view?.runId ?? runId,
		durationMs: view?.duration,
		counts: countStatuses(view),
		...(saved ? { snapshot: saved } : {}),
	};
	if (outcome.status === "ok") return { ...base, output: outcome.output };
	if (outcome.status === "suspended") return { ...base, waits: outcome.waits };
	const e = outcome.error as {
		name?: unknown;
		message?: unknown;
		code?: unknown;
	} | null;
	return {
		...base,
		error: {
			name: typeof e?.name === "string" ? e.name : "Error",
			message:
				typeof e?.message === "string" ? e.message : String(outcome.error),
			...(typeof e?.code === "string" ? { code: e.code } : {}),
			...(view?.failedAt !== undefined ? { at: view.failedAt } : {}),
		},
	};
}

async function drawRun(
	s: Session,
	title: string,
	description: ReturnType<LoadedPipe["describe"]>,
	view: RunView | undefined,
	flags: DrawOptions,
): Promise<void> {
	if (!flags.mermaid && !flags.link && !flags.open && !flags.out) return;
	await emitDiagram(
		s.io,
		title,
		toMermaid(description, view),
		renderTree(description, view),
		withOut(s, flags),
		said(s),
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
	s: Session,
	source: Source,
	flags: RunFlags,
): Promise<number> {
	const p = await runnable(s, source);
	const input =
		flags.input === undefined
			? undefined
			: await readJSON(s.io.cwd, flags.input, "--input");
	const runId = flags.runId ?? `cli-${Date.now().toString(36)}`;
	return execute(
		s,
		p,
		flags,
		(options) => settle(() => p.start(input, { ...options, runId })),
		runId,
	);
}

/** esteira resume: resumes a snapshot (with --rerun and --signal) and shows how it went. */
export async function resume(
	s: Session,
	source: Source,
	flags: RunFlags,
): Promise<number> {
	if (!flags.snapshot) throw new UsageError((m) => m.resumeNeedsSnapshot);
	const snapshot = await readSnapshot(s.io.cwd, flags.snapshot);
	const loaded = await loadTarget(s.io.cwd, source.target, source.registry);
	if (loaded.stubbed)
		throw new UsageError((m) => m.resumeNeedsRegistry, undefined, "registry");
	const p = selectPipe(
		loaded,
		source.pipe ?? (loaded.pipes.size > 1 ? snapshot.pipe : undefined),
		source.target,
	);
	const extra: Record<string, unknown> = {};
	if (flags.rerun && flags.rerun.length > 0) extra.rerun = flags.rerun;
	if (flags.signal && flags.signal.length > 0)
		extra.signals = await signalsOf(s, flags.signal);
	return execute(
		s,
		p,
		flags,
		(options) =>
			settle(async () => ({
				status: "ok",
				output: await p.resume(snapshot, { ...options, ...extra }),
			})),
		snapshot.runId,
		{ snapshot, waits: waitsOf(snapshot) },
	);
}

/** esteira snapshot: what a snapshot holds, and its tree when the pipe is given. */
export async function inspect(
	s: Session,
	file: string,
	source: Partial<Source>,
	flags: DrawOptions & { state?: boolean },
): Promise<number> {
	const { io, m, paint: p } = s;
	const snapshot = await readSnapshot(io.cwd, file);
	const status = snapshotStatus(snapshot);
	const drawing = flags.mermaid || flags.link || flags.open || flags.out;
	if (!source.target && drawing)
		throw new UsageError((m) => m.drawingNeedsPipe);
	if (s.json) {
		io.out(
			toJSON({
				pipe: snapshot.pipe,
				runId: snapshot.runId,
				version: snapshot.version,
				status,
				at: snapshot.at,
				waits: snapshot.suspended ?? {},
				statePaths: Object.keys(snapshot.state),
				...(flags.state ? { state: snapshot.state } : {}),
				trail: snapshot.trail,
			}),
		);
		return 0;
	}
	const head = m.snapshotHead(
		snapshot.pipe,
		snapshot.runId,
		String(snapshot.version),
		snapshot.format,
	);
	io.out(s.classic ? head : p.bold(head));
	const where =
		status === "ok"
			? m.finished
			: status === "suspended"
				? m.suspendedAt(String(snapshot.at))
				: m.stoppedBefore(String(snapshot.at), status === "error");
	io.out(
		s.mode === "plain"
			? where
			: p.tone(
					status === "ok"
						? "ok"
						: status === "suspended"
							? "suspended"
							: "error",
					where,
				),
	);
	for (const [path, wait] of Object.entries(snapshot.suspended ?? {}))
		io.out(
			`  ${paintWait(s, formatWait({ ...(wait as Omit<WaitLike, "path">), path }))}`,
		);
	const paths = Object.keys(snapshot.state);
	io.out(m.statePaths(paths.length, paths.join(", ")));
	if (flags.state) io.out(s.highlight(toJSON(snapshot.state)));

	if (!source.target) {
		io.out(m.trail);
		for (const e of snapshot.trail) {
			const status =
				s.mode === "plain"
					? s.classic
						? e.status
						: (m.status[e.status] ?? e.status)
					: p.tone(
							e.status === "ok"
								? "ok"
								: e.status === "error" || e.status === "timeout"
									? "error"
									: "muted",
							m.status[e.status] ?? e.status,
						);
			io.out(
				`  ${e.path}  ${status}  ${e.duration}ms${e.attempts > 1 ? `  attempts=${e.attempts}` : ""}${e.choice ? `  → ${e.choice}` : ""}`,
			);
		}
		return 0;
	}
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	const pipe = selectPipe(
		loaded,
		source.pipe ?? (loaded.pipes.size > 1 ? snapshot.pipe : undefined),
		source.target,
	);
	if (pipe.name !== snapshot.pipe)
		s.note(m.snapshotOtherPipe(snapshot.pipe, pipe.name));
	const description = pipe.describe();
	const view = snapshotView(description, snapshot);
	io.out(s.tree(renderTree(description, view)));
	await drawRun(s, pipe.name, description, view, flags);
	return 0;
}

/** esteira validate: every issue of a spec; names are checked only against a real registry. */
export async function validate(
	s: Session,
	file: string,
	registryFile?: string,
): Promise<number> {
	const spec = await readSpec(s.io.cwd, file);
	const registry = registryFile
		? await loadRegistry(s.io.cwd, registryFile)
		: stubRegistry();
	const issues = validateSpec(spec, registry);
	if (s.json) {
		s.io.out(
			toJSON({
				valid: issues.length === 0,
				namesChecked: !!registryFile,
				issues,
			}),
		);
		return issues.length === 0 ? 0 : 1;
	}
	const p = s.paint;
	for (const issue of issues)
		s.io.out(
			s.mode === "plain"
				? `✗ ${issue.pointer || "/"}  ${issue.code}  ${issue.message}`
				: `${p.tone("error", "✗")} ${p.bold(issue.pointer || "/")}  ${p.tone("warn", issue.code)}  ${issue.message}`,
		);
	if (issues.length === 0) s.io.out(s.ok(s.m.valid));
	if (!registryFile) s.note(s.m.namesNotChecked);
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

/**
 * esteira json: the JSON spec of a pipe (pipe.toJSON), with the functions of a registry written by name:
 * --registry, or the `registry` export of the module. Lists the nodes left opaque; --strict exits 1 for them.
 */
export async function json(
	s: Session,
	source: Source,
	flags: { out?: string; strict?: boolean },
): Promise<number> {
	const { io, m } = s;
	const loaded = await loadTarget(io.cwd, source.target, source.registry);
	const p = await choosePipe(s, loaded, source.pipe, source.target);
	const registry = source.registry
		? await loadRegistry(io.cwd, source.registry)
		: loaded.registry;
	const spec = p.toJSON(registry ? { registry } : undefined);
	const text = toJSON(spec);
	if (flags.out) {
		const file = pathOf(io.cwd, flags.out);
		await writeFile(file, `${text}\n`);
		s.note(m.wrote(file));
	} else io.out(io.isTTY ? s.highlight(text) : text);
	const opaque = opaqueNodes(spec);
	const paint = s.paint;
	for (const node of opaque) {
		const line = m.opaque(
			node.path,
			node.kind,
			m.why[node.reason] ?? node.reason,
		);
		io.err(s.mode === "plain" ? line : paint.tone("warn", line));
	}
	if (opaque.length > 0) {
		io.err(
			s.mode === "plain"
				? m.opaqueCount(opaque.length)
				: paint.bold(paint.tone("warn", m.opaqueCount(opaque.length))),
		);
		if (!registry) s.note(m.opaqueNoRegistry);
	}
	return flags.strict && opaque.length > 0 ? 1 : 0;
}
