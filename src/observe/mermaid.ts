/**
 * toMermaid: the description of a pipe as a Mermaid flowchart, with the state of a run when there is one.
 * Pure. Layer: observe.
 */
import type { NodeStatus } from "../domain/context";
import { KINDS, type MermaidShape } from "../domain/kinds";
import type { Description } from "../domain/node";
import type { MonitorNode, RunView } from "./monitor";
import { type CanFuse, kindChain, mergedChildren, mergedPolicy } from "./tree";

const ORDER: readonly NodeStatus[] = [
	"pending",
	"running",
	"ok",
	"error",
	"aborted",
	"timeout",
	"skipped",
	"restored",
];

const STYLES: Record<NodeStatus, string> = {
	pending: "fill:#f5f5f5,stroke:#9e9e9e,color:#616161",
	running: "fill:#e3f2fd,stroke:#1e88e5",
	ok: "fill:#e8f5e9,stroke:#43a047",
	error: "fill:#ffebee,stroke:#e53935",
	aborted: "fill:#fff3e0,stroke:#fb8c00",
	timeout: "fill:#fff8e1,stroke:#f9a825",
	skipped: "fill:#fafafa,stroke:#bdbdbd,stroke-dasharray:4 2,color:#9e9e9e",
	restored: "fill:#ede7f6,stroke:#5e35b1",
};

const NO_DURATION: readonly NodeStatus[] = ["pending", "running", "skipped"];

/** Only a kind that absorbs another is fused (a step that runs a pipe); the target of a `when` stays a node of its own. */
const fuse: CanFuse = (outer, inner) =>
	KINDS[outer.kind].mermaid.absorbs === inner.kind;

/** True when the fused chain of d contains a kind drawn as a subgraph (a nested pipe). */
const drawsSubgraph = (d: Description): boolean =>
	kindChain(d, fuse).some((kind) => KINDS[kind].mermaid.shape === "subgraph");

interface Part {
	entries: Port[];
	exits: Port[];
}

interface Port {
	id: string;
	label?: string;
}

function escapeLabel(text: string): string {
	return text
		.replace(/"/g, "#quot;")
		.replace(/</g, "#lt;")
		.replace(/>/g, "#gt;");
}

function duration(ms: number): string {
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function index(root: MonitorNode, into = new Map<string, MonitorNode>()) {
	if (!into.has(root.path)) into.set(root.path, root);
	for (const child of root.children) index(child, into);
	return into;
}

/**
 * A top-down flowchart: strategy and `when` are diamonds, nested pipes are subgraphs, `parallel` branches
 * share their entries and exits. With a run, labels carry the status and nodes get a class per status; the
 * edge to the chosen case is drawn thicker.
 */
export function toMermaid(description: Description, run?: RunView): string {
	const nodes = run ? index(run.root) : undefined;
	const decls: string[] = [];
	const edges: string[] = [];
	const nodeIds: string[] = [];
	const groupIds: string[] = [];
	const statusOf = new Map<string, NodeStatus>();
	const thick: number[] = [];
	let nodeCount = 0;
	let groupCount = 0;

	const nextNode = (path: string): string => {
		const id = `n${++nodeCount}`;
		track(id, nodeIds, path);
		return id;
	};

	function track(id: string, into: string[], path: string | undefined) {
		into.push(id);
		if (path !== undefined && nodes) {
			statusOf.set(id, nodes.get(path)?.status ?? "pending");
		}
	}

	function label(
		title: string,
		policy: Description["policy"],
		path: string,
		root = false,
	): string {
		let out = escapeLabel(title);
		if (policy) {
			const parts: string[] = [];
			if (policy.retry !== undefined) parts.push(`retry=${policy.retry}`);
			if (policy.timeout !== undefined)
				parts.push(`timeout=${policy.timeout}ms`);
			if (parts.length > 0) out += `<br/>${parts.join(" ")}`;
		}
		if (run && nodes) {
			const found = root ? undefined : nodes.get(path);
			const status: NodeStatus = root
				? run.status
				: (found?.status ?? "pending");
			const ms = root ? run.duration : found?.duration;
			const parts: string[] = [status];
			if (ms !== undefined && !NO_DURATION.includes(status)) {
				parts.push(duration(ms));
			}
			if (found && found.attempts > 1) parts.push(`attempts=${found.attempts}`);
			if (found?.choice !== undefined)
				parts.push(`→ ${escapeLabel(found.choice)}`);
			out += `<br/>${parts.join(" ")}`;
		}
		return out;
	}

	const pad = (depth: number) => "  ".repeat(depth);

	function link(from: readonly Port[], to: readonly Port[]) {
		for (const a of from) {
			for (const b of to) {
				edges.push(
					a.label === undefined
						? `${a.id} --> ${b.id}`
						: `${a.id} -->|"${escapeLabel(a.label)}"| ${b.id}`,
				);
			}
		}
	}

	function sequence(
		stages: readonly Description[],
		depth: number,
		from: readonly Port[],
	): { entries: Port[]; exits: Port[] } {
		let entries: Port[] = [];
		let exits: readonly Port[] = from;
		stages.forEach((stage, i) => {
			const part = declare(stage, depth);
			link(exits, part.entries);
			if (i === 0) entries = part.entries;
			exits = part.exits;
		});
		return { entries, exits: [...exits] };
	}

	/** Parallel branches share the entries and exits of the group. */
	function branches(
		_d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const entries: Port[] = [];
		const exits: Port[] = [];
		for (const branch of children) {
			const part = declare(branch, depth);
			entries.push(...part.entries);
			exits.push(...part.exits);
		}
		return { entries, exits };
	}

	/** A diamond with one edge per case; the chosen one is drawn thicker. */
	function choice(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const id = nextNode(d.path);
		decls.push(`${pad(depth)}${id}{"${label(d.name, undefined, d.path)}"}`);
		const picked = nodes?.get(d.path)?.choice;
		const chosen =
			picked === undefined
				? undefined
				: (children.find((c) => c.path === `${d.path}:${picked}`) ??
					children.find((c) => c.path === `${d.path}:otherwise`));
		const exits: Port[] = [];
		for (const kase of children) {
			const part = declare(kase, depth);
			for (const entry of part.entries) {
				if (kase === chosen) thick.push(edges.length);
				edges.push(`${id} -->|"${escapeLabel(kase.name)}"| ${entry.id}`);
			}
			exits.push(...part.exits);
		}
		return { entries: [{ id }], exits };
	}

	/** A diamond "name?" with a "yes" edge to the target and a "no" exit. */
	function gate(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const id = nextNode(d.path);
		decls.push(
			`${pad(depth)}${id}{"${label(`${d.name}?`, undefined, d.path)}"}`,
		);
		const exits: Port[] = [];
		for (const target of children) {
			const part = declare(target, depth);
			for (const entry of part.entries)
				edges.push(`${id} -->|"yes"| ${entry.id}`);
			exits.push(...part.exits);
		}
		exits.push({ id, label: "no" });
		return { entries: [{ id }], exits };
	}

	/** A box, or a subgraph with the stages when the fused chain holds a nested pipe. */
	function box(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const policy = mergedPolicy(d, fuse);
		const inner = drawsSubgraph(d) ? children : [];
		if (inner.length > 0) {
			const id = `s${++groupCount}`;
			track(id, groupIds, d.path);
			decls.push(
				`${pad(depth)}subgraph ${id} ["${label(d.name, policy, d.path)}"]`,
			);
			const part = sequence(inner, depth + 1, []);
			decls.push(`${pad(depth)}end`);
			return part;
		}
		const id = nextNode(d.path);
		decls.push(`${pad(depth)}${id}["${label(d.name, policy, d.path)}"]`);
		return { entries: [{ id }], exits: [{ id }] };
	}

	const draw: Record<
		MermaidShape,
		(d: Description, children: readonly Description[], depth: number) => Part
	> = { box, subgraph: box, branches, choice, gate };

	function declare(d: Description, depth: number): Part {
		return draw[KINDS[d.kind].mermaid.shape](d, mergedChildren(d, fuse), depth);
	}

	const rootLabel = label(
		description.mode === "sync"
			? `${description.name} [sync]`
			: description.name,
		undefined,
		"",
		true,
	);
	decls.push(`  n0(["${rootLabel}"])`);
	if (run) statusOf.set("n0", run.status);
	const lines = ["flowchart TD"];
	sequence(mergedChildren(description, fuse), 1, [{ id: "n0" }]);
	lines.push(...decls, ...edges.map((e) => `  ${e}`));
	if (run) {
		const ids = ["n0", ...nodeIds, ...groupIds];
		const used = ORDER.filter((s) => ids.some((id) => statusOf.get(id) === s));
		for (const s of used) lines.push(`  classDef ${s} ${STYLES[s]}`);
		for (const s of used) {
			lines.push(
				`  class ${ids.filter((id) => statusOf.get(id) === s).join(",")} ${s}`,
			);
		}
		for (const i of thick) lines.push(`  linkStyle ${i} stroke-width:3px`);
	}
	return lines.join("\n");
}
