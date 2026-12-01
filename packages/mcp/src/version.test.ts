import { expect, test } from "bun:test";
import { join } from "node:path";
import { VERSION } from "./version";

test("the version the server reports is the version of the package", async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(VERSION).toBe(manifest.version);
});
