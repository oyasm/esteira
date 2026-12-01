import { expect, test } from "bun:test";
import { validate } from "./authoring";
import { GUIDE } from "./guide";

const blocks = [...GUIDE.matchAll(/```json\n([\s\S]*?)```/g)].map((match) =>
	JSON.parse(match[1] ?? ""),
);

test("every json block of the guide is a spec that validates", () => {
	expect(blocks.length).toBeGreaterThanOrEqual(5);
	for (const block of blocks)
		expect({
			name: block.name,
			issues: validate({ kind: "none" }, block).issues,
		}).toEqual({ name: block.name, issues: [] });
});

test("the guide names every tool", () => {
	for (const tool of [
		"registry",
		"validate",
		"draw",
		"parse_expr",
		"to_typescript",
		"list",
		"run",
		"resume",
		"snapshot",
	])
		expect(GUIDE).toContain(`\`${tool}\``);
});
