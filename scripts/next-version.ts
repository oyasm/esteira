/**
 * Prints the next version of a group: `bun scripts/next-version.ts <stable|experimental> <major|minor|patch|auto>
 * [--pre N]`. `auto` is the bump the `next` channel previews (pendingBump); `--pre N` gives the prerelease
 * `x.y.z-next.N`. Layer: tooling (not shipped).
 */
import { groupOf, versionOf } from "./groups";
import { type Bump, nextVersion, pendingBump } from "./release-lib";

const [groupArg, bumpArg, ...rest] = process.argv.slice(2);
const group = groupOf(groupArg);
const current = await versionOf(group);

const BUMPS = ["major", "minor", "patch", "auto"];
if (!bumpArg || !BUMPS.includes(bumpArg))
	throw new Error(`expected a bump (${BUMPS.join(" | ")}), got ${bumpArg}`);
const bump: Bump =
	bumpArg === "auto" ? pendingBump(group, current) : (bumpArg as Bump);

const preAt = rest.indexOf("--pre");
const pre = preAt === -1 ? undefined : Number(rest[preAt + 1]);

console.log(nextVersion(current, bump, pre));
