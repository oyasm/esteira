/**
 * Layer: domain. The version of a pipe, stored in every snapshot: a hash of its structure. resume compares it with the
 * version of the pipe it runs, and throws EsteiraError "snapshot-mismatch" when they differ. A manual version
 * (pipe(name, { version })) replaces the hash, and the migrations of pipe(name, { migrate }) are kept next to
 * it, by the version they migrate from. Pure and synchronous (it runs
 * inside sync pipes), with no node: imports: TextEncoder and BigInt exist in Bun, Node >= 22 and browsers.
 */
import { kindOf } from "./kinds";
import type { CompiledPipe, Description, Mode, NodeKind } from "./node";
import type { SnapshotData } from "./snapshot";

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

/** FNV-1a 64-bit over the UTF-8 bytes of text, as 16 lowercase hex digits. */
export function fnv1a64(text: string): string {
	let hash = OFFSET;
	for (const byte of new TextEncoder().encode(text)) {
		hash ^= BigInt(byte);
		hash = (hash * PRIME) & MASK;
	}
	return hash.toString(16).padStart(16, "0");
}

/** JSON with object keys sorted, arrays in order, undefined properties dropped. */
export function canonical(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map((item) => (item === undefined ? "null" : canonical(item))).join(",")}]`;
	}
	if (typeof value === "object" && value !== null) {
		const record = value as Record<string, unknown>;
		const parts: string[] = [];
		for (const key of Object.keys(record).sort()) {
			if (record[key] === undefined) continue;
			parts.push(`${JSON.stringify(key)}:${canonical(record[key])}`);
		}
		return `{${parts.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/** The format tag hashed in front of the structure; bump it when the algorithm or the inputs change. */
export const VERSION_FORMAT = "esteira-snapshot/1";

/** One node of the hashed structure. */
interface Hashed {
	kind: NodeKind;
	name: string;
	path: string;
	mode: Mode;
	cases?: string[];
	children: Hashed[];
	codec?: true;
	snapshot?: false;
	settle?: true;
	outcome?: true;
	sleep?: true;
}

/**
 * The hashed structure: describe() without policy (retry, timeout, concurrency) and without names of nested
 * pipes, plus a codec mark (encode/decode), a snapshot: false mark, and the settle and needs marks of a parallel
 * group, and the outcome mark of a node with settle (each only when present). Policy does not change the shape of the state; codecs, exclusions and settle
 * change the shape of the snapshot, and needs decides which outputs the state of a branch holds.
 */
export function structureOf(pipe: CompiledPipe): unknown {
	const walk = (d: Description, outer: string | undefined): Hashed => {
		const out: Hashed = {
			kind: d.kind,
			name: d.name,
			path: d.path,
			mode: d.mode,
			children: d.children.map((child) => walk(child, d.path)),
		};
		if (d.cases) out.cases = [...d.cases];
		// A step and its target share a path: the marks belong to the outer node.
		const node = outer !== d.path ? pipe.byPath.get(d.path) : undefined;
		if (node) Object.assign(out, kindOf(node).structure(node));
		return out;
	};
	return walk(pipe.describe(), undefined);
}

const versions = new WeakMap<CompiledPipe, string>();
const manual = new WeakMap<CompiledPipe, string>();

/** Gives a compiled pipe a manual version, which versionOf returns in place of the hash. */
export function pinVersion(pipe: CompiledPipe, version: string): void {
	manual.set(pipe, version);
	versions.set(pipe, version);
}

/** The manual version of a compiled pipe, or undefined when its version is the hash. */
export function manualVersionOf(pipe: CompiledPipe): string | undefined {
	return manual.get(pipe);
}

/**
 * The version of a pipe: its manual version when it has one, else "1:" and the FNV-1a 64 hash of its
 * structure (see structureOf), cached per compiled pipe. Limit of the hash: only the structure is hashed.
 * Changing the body of a function, the function registered under a name, or a selector without changing
 * its cases is not detected; a manual version is how to say that such a change breaks old snapshots.
 */
export function versionOf(pipe: CompiledPipe): string {
	let found = versions.get(pipe);
	if (found === undefined) {
		found = `1:${fnv1a64(`${VERSION_FORMAT}\n${canonical(structureOf(pipe))}`)}`;
		versions.set(pipe, found);
	}
	return found;
}

/**
 * A step of migration: takes a snapshot of the version it is keyed by and gives one of a later version. It
 * returns unknown here because resume checks what it gives before using it.
 */
export type Migration = (snapshot: SnapshotData) => unknown;

/** The migrations of a pipe, by the version each one migrates from. */
export type Migrations = Readonly<Record<string, Migration>>;

const migrations = new WeakMap<CompiledPipe, Migrations>();

/** Gives a compiled pipe the migrations of its old snapshots. */
export function setMigrations(pipe: CompiledPipe, table: Migrations): void {
	migrations.set(pipe, table);
}

/** The migrations of a compiled pipe, or undefined when it has none. */
export function migrationsOf(pipe: CompiledPipe): Migrations | undefined {
	return migrations.get(pipe);
}
