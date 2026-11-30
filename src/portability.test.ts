import { expect, test } from "bun:test";
import { join } from "node:path";

// The library loads on Bun, Node >= 22 and browsers: no node: imports and no runtime-specific globals.
test("no source module imports node: or uses Bun, process or Buffer", async () => {
	const src = import.meta.dir;
	const offenders: string[] = [];
	for (const file of new Bun.Glob("**/*.ts").scanSync(src)) {
		if (/\.(test|fixtures)\.ts$/.test(file)) continue;
		const code = await Bun.file(join(src, file)).text();
		for (const pattern of [
			/from\s+["']node:/,
			/import\(\s*["']node:/,
			/\bBun\./,
			/\bprocess\./,
			/\bBuffer\b/,
		]) {
			if (pattern.test(code)) offenders.push(`${file}: ${pattern}`);
		}
	}
	expect(offenders).toEqual([]);
});
