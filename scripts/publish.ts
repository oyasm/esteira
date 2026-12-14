/**
 * Publishes a group to npm: `bun scripts/publish.ts <stable|experimental> --tag <next|latest> [--dry-run]
 * [--no-build]`. Builds every dist (unless --no-build), then publishes the members in their order (a package
 * after the ones it imports), each with `npm publish --access public --tag <tag>`, plus `--provenance` inside
 * GitHub Actions. A version already in the registry is skipped, so publishing again after a failure halfway is
 * safe. Inside GitHub Actions with `id-token: write`, npm authenticates by trusted publishing (OIDC); elsewhere
 * it uses the login of the machine. Layer: tooling (not shipped).
 */
import { join } from "node:path";
import { GROUPS, groupOf, ROOT, readManifest } from "./groups";

const args = process.argv.slice(2);
const group = groupOf(args[0]);
const tagAt = args.indexOf("--tag");
const tag = tagAt === -1 ? undefined : args[tagAt + 1];
if (tag !== "next" && tag !== "latest")
	throw new Error(`expected --tag next or --tag latest, got ${tag}`);
const dryRun = args.includes("--dry-run");
const ci = process.env.GITHUB_ACTIONS === "true";

function run(cmd: string[], cwd = ROOT): void {
	const out = Bun.spawnSync(cmd, {
		cwd,
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	});
	if (out.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}`);
}

/** Whether name@version is already in the registry (a 404 means it is not; any other failure throws). */
function published(name: string, version: string): boolean {
	const out = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], {
		cwd: ROOT,
	});
	if (out.exitCode === 0) return out.stdout.toString().trim() === version;
	const error = out.stderr.toString();
	if (error.includes("E404")) return false;
	throw new Error(`npm view ${name}@${version} failed:\n${error}`);
}

if (tag === "latest" && !dryRun && !ci)
	console.warn(
		"publishing to latest from outside CI: make sure this is the first publish",
	);

if (!args.includes("--no-build")) run(["bun", "run", "build:packages"]);

for (const member of GROUPS[group].members) {
	const { name, version } = await readManifest(member);
	if (published(name, version)) {
		console.log(`skip ${name}@${version}: already published`);
		continue;
	}
	const cmd = ["npm", "publish", "--access", "public", "--tag", tag];
	if (ci) cmd.push("--provenance");
	if (dryRun) cmd.push("--dry-run");
	console.log(`${dryRun ? "dry run" : "publish"} ${name}@${version} (${tag})`);
	run(cmd, join(ROOT, member.dir));
}
