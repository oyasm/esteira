/**
 * Type-checks a project that installed the packages as a strict consumer does, with `skipLibCheck: false`:
 * a declaration that refers to a type stripped from the build (`@internal`) fails here and nowhere else.
 * Runs the two compilers of the repository, TypeScript 5 and 7. Layer: tooling (not shipped).
 */
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const COMPILERS = ["typescript-language-service", "typescript"];

/** Throws with the errors of the compiler when the declarations of one of the entries do not compile. */
export function checkConsumerTypes(
	project: string,
	entries: readonly string[],
): void {
	writeFileSync(
		join(project, "consumer.mts"),
		entries
			.map((entry, i) => `import * as e${i} from "${entry}";\nvoid e${i};\n`)
			.join(""),
	);
	writeFileSync(
		join(project, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				noEmit: true,
				strict: true,
				target: "es2023",
				module: "nodenext",
				moduleResolution: "nodenext",
				skipLibCheck: false,
			},
			files: ["consumer.mts"],
		}),
	);
	for (const compiler of COMPILERS) {
		const tsc = join(root, "node_modules", compiler, "bin/tsc");
		const result = Bun.spawnSync(["node", tsc, "-p", project], {
			cwd: project,
			stderr: "pipe",
		});
		if (result.exitCode !== 0)
			throw new Error(
				`the published types do not compile with skipLibCheck: false (${compiler}):\n${result.stdout}${result.stderr}`,
			);
	}
	console.log(`ok types of ${entries.length} entries (skipLibCheck: false)`);
}
