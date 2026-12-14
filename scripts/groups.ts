/**
 * The version groups of the repository: the packages that are versioned and released together. "stable" goes
 * to 1.0 and freezes (semver applies); "experimental" stays in 0.x with a version of its own. No stable package
 * depends on an experimental one. Each group lists its packages in publish order (a package after the ones it
 * imports), its changelog and the prefix of its git tags. Layer: tooling (not shipped).
 */
import { join, resolve } from "node:path";

export type GroupName = "stable" | "experimental";

export interface Member {
	/** The npm name. */
	readonly name: string;
	/** The folder of its package.json, relative to the root. */
	readonly dir: string;
	/** Source files that repeat the version (`VERSION = "x.y.z"`), relative to the root, kept in step. */
	readonly versionFiles?: readonly string[];
}

export interface Group {
	readonly members: readonly Member[];
	/** The changelog of the group, relative to the root. */
	readonly changelog: string;
	/** The git tag of version v is `${tagPrefix}${v}`. */
	readonly tagPrefix: string;
}

export const ROOT = resolve(import.meta.dir, "..");

export const GROUPS: Record<GroupName, Group> = {
	stable: {
		members: [
			{ name: "@esteira/core", dir: "." },
			{ name: "@esteira/http", dir: "packages/http" },
			{ name: "@esteira/otel", dir: "packages/otel" },
			{ name: "@esteira/codegen", dir: "packages/codegen" },
			{ name: "@esteira/cli", dir: "packages/cli" },
		],
		changelog: "CHANGELOG.md",
		tagPrefix: "v",
	},
	experimental: {
		members: [
			{ name: "@esteira/ui-model", dir: "packages/ui-model" },
			{ name: "@esteira/dashboard", dir: "packages/dashboard" },
			{ name: "@esteira/editor", dir: "packages/editor" },
			{
				name: "@esteira/mcp",
				dir: "packages/mcp",
				versionFiles: ["packages/mcp/src/version.ts"],
			},
		],
		changelog: "packages/CHANGELOG.md",
		tagPrefix: "experimental-v",
	},
};

/** Every package of the repository, stable first, each group in publish order. */
export const ALL_MEMBERS: readonly Member[] = [
	...GROUPS.stable.members,
	...GROUPS.experimental.members,
];

export function groupOf(arg: string | undefined): GroupName {
	if (arg === "stable" || arg === "experimental") return arg;
	throw new Error(`expected a group (stable | experimental), got ${arg}`);
}

export function manifestPath(member: Member): string {
	return join(ROOT, member.dir, "package.json");
}

export interface Manifest {
	name: string;
	version: string;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	[key: string]: unknown;
}

export async function readManifest(member: Member): Promise<Manifest> {
	return (await Bun.file(manifestPath(member)).json()) as Manifest;
}

/** The version of a group: every member must have the same one. */
export async function versionOf(group: GroupName): Promise<string> {
	const versions = new Set<string>();
	for (const member of GROUPS[group].members)
		versions.add((await readManifest(member)).version);
	if (versions.size !== 1)
		throw new Error(
			`the ${group} group has more than one version: ${[...versions].join(", ")}`,
		);
	return [...versions][0] as string;
}
