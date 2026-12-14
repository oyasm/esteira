/**
 * The semver guard of the stable group: what the API snapshots (export names per entry) may change against the
 * last stable tag. A name removed needs a major; a name added needs at least a minor (not a patch). The
 * snapshots hold names only: a signature that changes is up to review and the type tests. Layer: tooling.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { GROUPS, ROOT } from "../../scripts/groups";

/** The API snapshot of each stable package, relative to the root. */
export const STABLE_SNAPSHOTS: readonly string[] = GROUPS.stable.members.map(
	(m) =>
		m.dir === "." ? "tests/api/api.snapshot.txt" : `${m.dir}/api.snapshot.txt`,
);

type Version = readonly [number, number, number];

export function parseVersion(text: string): Version {
	const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
	if (!match) throw new Error(`not a version: ${text}`);
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const linesOf = (text: string): Set<string> =>
	new Set(
		text
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line !== ""),
	);

/**
 * What breaks semver between the snapshot of a release (`before`, at version `from`) and the snapshot now
 * (`after`, at version `to`): empty when nothing does. Section headers (`# entry`) count as lines, so an entry
 * that goes away is a removal too.
 */
export function compatProblems(
	file: string,
	before: string,
	after: string,
	from: Version,
	to: Version,
): string[] {
	const old = linesOf(before);
	const now = linesOf(after);
	const removed = [...old].filter((line) => !now.has(line));
	const added = [...now].filter((line) => !old.has(line));
	const major = to[0] > from[0];
	const patchOnly = to[0] === from[0] && to[1] === from[1] && to[2] > from[2];
	const problems: string[] = [];
	if (removed.length > 0 && !major)
		problems.push(
			`${file}: removed without a major (${from.join(".")} → ${to.join(".")}): ${removed.join(", ")}`,
		);
	if (added.length > 0 && patchOnly)
		problems.push(
			`${file}: added in a patch (${from.join(".")} → ${to.join(".")}), it needs a minor: ${added.join(", ")}`,
		);
	return problems;
}

const git = (...args: string[]): string =>
	execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

/** The last stable tag of the 1.x line or later (v1.0.0, v1.2.3...), or undefined before 1.0.0 is tagged. */
export function lastStableTag(): string | undefined {
	const prefix = GROUPS.stable.tagPrefix;
	const tags = git("tag", "--list", `${prefix}*`)
		.split("\n")
		.filter((tag) => /^\d+\.\d+\.\d+$/.test(tag.slice(prefix.length)))
		.filter((tag) => parseVersion(tag.slice(prefix.length))[0] >= 1)
		.sort((a, b) => {
			const x = parseVersion(a.slice(prefix.length));
			const y = parseVersion(b.slice(prefix.length));
			return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
		});
	return tags.at(-1);
}

/** The snapshot of file at tag, or "" when the file did not exist then (a package that came later). */
export function snapshotAt(tag: string, file: string): string {
	try {
		return git("show", `${tag}:${file}`);
	} catch {
		return "";
	}
}

export const currentVersion = async (): Promise<string> =>
	(await Bun.file(join(ROOT, "package.json")).json()).version;
