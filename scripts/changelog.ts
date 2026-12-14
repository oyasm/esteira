/**
 * The changelog of a group: `bun scripts/changelog.ts <stable|experimental> close <version>` renames its
 * `## Unreleased` section to `## version (date)` (and fails when it is missing or empty);
 * `bun scripts/changelog.ts <stable|experimental> section <version>` prints the body of that version, for the
 * notes of a GitHub release. Layer: tooling (not shipped).
 */
import { join } from "node:path";
import { GROUPS, groupOf, ROOT } from "./groups";
import { changelogSection, closeChangelog } from "./release-lib";

const [groupArg, command, version] = process.argv.slice(2);
const path = join(ROOT, GROUPS[groupOf(groupArg)].changelog);
if (!version) throw new Error("expected a version");
const text = await Bun.file(path).text();

if (command === "close") {
	const date = new Date().toISOString().slice(0, 10);
	await Bun.write(path, closeChangelog(text, version, date));
	console.log(`${GROUPS[groupOf(groupArg)].changelog}: ${version} (${date})`);
} else if (command === "section") {
	console.log(changelogSection(text, version));
} else {
	throw new Error(`expected close or section, got ${command}`);
}
