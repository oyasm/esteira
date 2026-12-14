/**
 * Sets the version of a group: `bun scripts/set-version.ts <stable|experimental> <version>`. Writes `version`
 * in the package.json of every member and in the source files that repeat it (versionFiles), and rewrites the
 * range every package of the repository declares on a member (dependencies and peerDependencies; a
 * `workspace:` range is left alone) to rangeFor(version): `^x.y.z` for a release, exact for a prerelease.
 * Layer: tooling (not shipped).
 */
import { join } from "node:path";
import {
	ALL_MEMBERS,
	GROUPS,
	groupOf,
	type Manifest,
	manifestPath,
	ROOT,
	readManifest,
} from "./groups";
import { rangeFor, withVersionConstant } from "./release-lib";

const [groupArg, version] = process.argv.slice(2);
const group = groupOf(groupArg);
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))
	throw new Error(`expected a version x.y.z[-pre], got ${version}`);

const names = new Set(GROUPS[group].members.map((member) => member.name));
const range = rangeFor(version);

function rewrite(deps: Record<string, string> | undefined): void {
	if (!deps) return;
	for (const name of Object.keys(deps))
		if (names.has(name) && !deps[name]?.startsWith("workspace:"))
			deps[name] = range;
}

for (const member of ALL_MEMBERS) {
	const manifest: Manifest = await readManifest(member);
	if (names.has(member.name)) manifest.version = version;
	rewrite(manifest.dependencies);
	rewrite(manifest.peerDependencies);
	await Bun.write(
		manifestPath(member),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);
}

for (const member of GROUPS[group].members)
	for (const file of member.versionFiles ?? []) {
		const path = join(ROOT, file);
		await Bun.write(
			path,
			withVersionConstant(await Bun.file(path).text(), version),
		);
	}

console.log(`${group}: ${version} (internal range ${range})`);
