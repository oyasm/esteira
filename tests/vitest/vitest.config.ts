import { defineConfig } from "vitest/config";

const src = (path: string) =>
	decodeURIComponent(new URL(`../../src/${path}`, import.meta.url).pathname);

// The specs import "@esteira/core", "@esteira/core/observe" and "@esteira/core/testing" as a user would; here they point at the sources.
export default defineConfig({
	resolve: {
		alias: [
			{
				find: /^@esteira\/core\/testing$/,
				replacement: src("testing/index.ts"),
			},
			{
				find: /^@esteira\/core\/observe$/,
				replacement: src("observe/index.ts"),
			},
			{ find: /^@esteira\/core$/, replacement: src("index.ts") },
		],
	},
	test: {
		include: ["*.spec.ts"],
		environment: "node",
	},
});
