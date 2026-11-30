/**
 * Type-checks every packages/* that has a tsconfig (tsc --noEmit -p) and fails if any of them fails.
 * Layer: scripts.
 */
import { existsSync, readdirSync } from "node:fs";

const root = new URL("../packages/", import.meta.url).pathname;
const failed: string[] = [];
for (const name of readdirSync(root).sort()) {
	const project = `${root}${name}/tsconfig.json`;
	if (!existsSync(project)) continue;
	const run = Bun.spawnSync(["bun", "x", "tsc", "--noEmit", "-p", project], {
		stdout: "inherit",
		stderr: "inherit",
	});
	if (run.exitCode !== 0) failed.push(name);
}
if (failed.length > 0) {
	console.error(`check:packages failed: ${failed.join(", ")}`);
	process.exit(1);
}
