/**
 * The drawing of a Description tree as Mermaid declarations and edges, node by node, with the status of
 * each node when a run is given. Layer: observe.
 */
import type { NodeStatus } from "../domain/context";
import type { Description } from "../domain/node";
import { OBSERVE_KINDS } from "./kinds";
import { escapeLabel, statusLine, titleWithPolicy } from "./mermaid-label";
import type { MonitorNode, RunView } from "./monitor-types";
import { type CanFuse, kindChain, mergedChildren, mergedPolicy } from "./tree";

/** Only a kind that absorbs another is fused (a step that runs a pipe); the target of a `when` stays a node of its own. */
const fuse: CanFuse = (outer, inner) =>
	OBSERVE_KINDS[outer.kind].mermaid.absorbs === inner.kind;

/** True when the fused chain of d contains a kind drawn as a subgraph (a nested pipe). */
const drawsSubgraph = (d: Description): boolean =>
	kindChain(d, fuse).some(
		(kind) => OBSERVE_KINDS[kind].mermaid.shape === "subgraph",
	);

interface Port {
	id: string;
	label?: string;
}

interface Part {
	entries: Port[];
	exits: Port[];
}

const pad = (depth: number) => "  ".repeat(depth);

export class MermaidDrawing {
	readonly decls: string[] = [];
	readonly edges: string[] = [];
	readonly nodeIds: string[] = [];
	readonly groupIds: string[] = [];
	readonly statusOf = new Map<string, NodeStatus>();
	/** Indexes in `edges` of the edges to a chosen case. */
	readonly thick: number[] = [];
	private nodeCount = 0;
	private groupCount = 0;

	constructor(private readonly nodes?: ReadonlyMap<string, MonitorNode>) {}

	/** The first node: the pipe itself, "n0". */
	addRoot(description: Description, run?: RunView): void {
		const title =
			description.mode === "sync"
				? `${description.name} [sync]`
				: description.name;
		const status = run ? statusLine(run.status, run.duration) : "";
		this.decls.push(`  n0(["${escapeLabel(title)}${status}"])`);
		if (run) this.statusOf.set("n0", run.status);
	}

	/** Draws the stages one after the other, linking each to the previous exits. */
	sequence(
		stages: readonly Description[],
		depth: number,
		from: readonly Port[],
	): Part {
		let entries: Port[] = [];
		let exits: readonly Port[] = from;
		stages.forEach((stage, i) => {
			const part = this.declare(stage, depth);
			this.link(exits, part.entries);
			if (i === 0) entries = part.entries;
			exits = part.exits;
		});
		return { entries, exits: [...exits] };
	}

	private label(title: string, policy: Description["policy"], path: string) {
		const base = titleWithPolicy(title, policy);
		if (!this.nodes) return base;
		const found = this.nodes.get(path);
		return (
			base + statusLine(found?.status ?? "pending", found?.duration, found)
		);
	}

	private track(id: string, into: string[], path: string): void {
		into.push(id);
		if (this.nodes) {
			this.statusOf.set(id, this.nodes.get(path)?.status ?? "pending");
		}
	}

	private nextNode(path: string): string {
		const id = `n${++this.nodeCount}`;
		this.track(id, this.nodeIds, path);
		return id;
	}

	private link(from: readonly Port[], to: readonly Port[]): void {
		for (const a of from) {
			for (const b of to) {
				this.edges.push(
					a.label === undefined
						? `${a.id} --> ${b.id}`
						: `${a.id} -->|"${escapeLabel(a.label)}"| ${b.id}`,
				);
			}
		}
	}

	private declare(d: Description, depth: number): Part {
		const children = mergedChildren(d, fuse);
		switch (OBSERVE_KINDS[d.kind].mermaid.shape) {
			case "box":
			case "subgraph":
				return this.box(d, children, depth);
			case "branches":
				return this.branches(d, children, depth);
			case "choice":
				return this.choice(d, children, depth);
			case "gate":
				return this.gate(d, children, depth);
		}
	}

	/**
	 * Parallel branches share the entries and exits of the group. With `needs`, an edge goes from each needed
	 * branch to its dependent; a dependent is no entry of the group and a needed branch is no exit of it.
	 */
	private branches(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const needs = mergedPolicy(d, fuse)?.needs;
		const parts = new Map<string, Part>();
		const entries: Port[] = [];
		const exits: Port[] = [];
		const needed = new Set<string>();
		for (const list of Object.values(needs ?? {})) {
			for (const name of list) needed.add(name);
		}
		for (const branch of children) {
			const part = this.declare(branch, depth);
			parts.set(branch.name, part);
			if (!needs?.[branch.name]) entries.push(...part.entries);
			if (!needed.has(branch.name)) exits.push(...part.exits);
		}
		for (const branch of children) {
			for (const name of needs?.[branch.name] ?? []) {
				const from = parts.get(name);
				const to = parts.get(branch.name);
				if (from && to) this.link(from.exits, to.entries);
			}
		}
		return { entries, exits };
	}

	/** The case that ran, or the otherwise branch when the chosen key has no case of its own. */
	private chosenCase(
		d: Description,
		children: readonly Description[],
	): Description | undefined {
		const picked = this.nodes?.get(d.path)?.choice;
		if (picked === undefined) return undefined;
		return (
			children.find((c) => c.path === `${d.path}:${picked}`) ??
			children.find((c) => c.path === `${d.path}:otherwise`)
		);
	}

	/** A diamond with one edge per case; the chosen one is drawn thicker. */
	private choice(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const id = this.nextNode(d.path);
		this.decls.push(
			`${pad(depth)}${id}{"${this.label(d.name, undefined, d.path)}"}`,
		);
		const chosen = this.chosenCase(d, children);
		const exits: Port[] = [];
		for (const kase of children) {
			const part = this.declare(kase, depth);
			for (const entry of part.entries) {
				if (kase === chosen) this.thick.push(this.edges.length);
				this.edges.push(`${id} -->|"${escapeLabel(kase.name)}"| ${entry.id}`);
			}
			exits.push(...part.exits);
		}
		return { entries: [{ id }], exits };
	}

	/** A diamond "name?" with a "yes" edge to the target and a "no" exit. */
	private gate(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const id = this.nextNode(d.path);
		const text = this.label(`${d.name}?`, undefined, d.path);
		this.decls.push(`${pad(depth)}${id}{"${text}"}`);
		const exits: Port[] = [];
		for (const target of children) {
			const part = this.declare(target, depth);
			for (const entry of part.entries) {
				this.edges.push(`${id} -->|"yes"| ${entry.id}`);
			}
			exits.push(...part.exits);
		}
		exits.push({ id, label: "no" });
		return { entries: [{ id }], exits };
	}

	/** A box, or a subgraph with the stages when the fused chain holds a nested pipe. */
	private box(
		d: Description,
		children: readonly Description[],
		depth: number,
	): Part {
		const policy = mergedPolicy(d, fuse);
		const text = this.label(d.name, policy, d.path);
		const inner = drawsSubgraph(d) ? children : [];
		if (inner.length > 0) {
			const id = `s${++this.groupCount}`;
			this.track(id, this.groupIds, d.path);
			this.decls.push(`${pad(depth)}subgraph ${id} ["${text}"]`);
			const part = this.sequence(inner, depth + 1, []);
			this.decls.push(`${pad(depth)}end`);
			return part;
		}
		const id = this.nextNode(d.path);
		this.decls.push(`${pad(depth)}${id}["${text}"]`);
		return { entries: [{ id }], exits: [{ id }] };
	}
}

/** The stages of the root pipe, as drawn under the root. */
export function rootStages(description: Description): readonly Description[] {
	return mergedChildren(description, fuse);
}
