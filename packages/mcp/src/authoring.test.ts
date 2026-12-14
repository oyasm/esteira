import { describe, expect, test } from "bun:test";
import { draw, generate, readExpr, validate } from "./authoring";
import { manifest, registry, spec } from "./fixtures";
import { type Source, sourceOf } from "./registry";

const none: Source = { kind: "none" };
const byManifest = sourceOf(undefined, manifest);
const byModule = sourceOf(registry, undefined);
const unknownName = {
	name: "numbers",
	stages: [{ twice: { use: "triple", from: "$input.n" } }],
};
const badPath = {
	name: "numbers",
	stages: [{ twice: { use: "double", from: "$later" } }],
};

describe("validate", () => {
	test("without a registry: names are not checked and are listed", () => {
		expect(validate(none, spec)).toEqual({
			valid: true,
			namesChecked: false,
			issues: [],
			requiredNames: {
				functions: ["double", "inc"],
				pipes: ["totals"],
				codecs: [],
				retryWhen: ["transient"],
				schemas: [],
			},
		});
		expect(validate(none, unknownName).valid).toBe(true);
	});

	test("without a registry: paths and shapes are still checked", () => {
		const paths = validate(none, badPath);
		expect(paths.valid).toBe(false);
		expect(paths.issues.map((issue) => issue.code)).toEqual(["unknown_path"]);
		const shape = validate(none, "not a spec");
		expect(shape.valid).toBe(false);
		expect(shape.issues[0]?.code).toBe("invalid_shape");
	});

	for (const [name, source] of [
		["a manifest", byManifest],
		["a registry", byModule],
	] as const)
		test(`with ${name}: names are checked`, () => {
			expect(validate(source, spec)).toEqual({
				valid: true,
				namesChecked: true,
				issues: [],
			});
			const wrong = validate(source, unknownName);
			expect(wrong.valid).toBe(false);
			expect(wrong.issues).toEqual([
				expect.objectContaining({
					code: "unknown_function",
					pointer: "/stages/0/twice/use",
				}),
			]);
		});
});

describe("draw", () => {
	test("a tree by default, Mermaid or both when asked", () => {
		const tree = draw(byModule, spec);
		expect(tree).toEqual({
			ok: true,
			tree: expect.stringContaining("twice"),
			namesChecked: true,
			notes: [],
		});
		const mermaid = draw(byModule, spec, "mermaid");
		expect(mermaid.ok && mermaid.tree).toBeUndefined();
		expect(mermaid.ok && mermaid.mermaid).toContain("flowchart");
		const both = draw(byModule, spec, "both");
		expect(both.ok && both.tree && both.mermaid).toBeTruthy();
	});

	test("the real registry draws the steps of a registered pipe; ghosts say they are placeholders", () => {
		const real = draw(byModule, spec);
		expect(real.ok && real.tree).toContain("total");
		for (const source of [none, byManifest]) {
			const ghost = draw(source, spec);
			expect(ghost.ok && ghost.tree).toContain("ghost");
			expect(ghost.ok && ghost.notes).toHaveLength(1);
		}
		const plain = draw(none, unknownName);
		expect(plain.ok && plain.notes).toEqual([]);
	});

	test("an invalid spec is refused with its issues", () => {
		const refused = draw(none, badPath);
		expect(refused.ok).toBe(false);
		expect(!refused.ok && refused.issues[0]?.code).toBe("unknown_path");
		expect(draw(byManifest, unknownName).ok).toBe(false);
	});
});

describe("generate", () => {
	test("the TypeScript declaration of a valid spec, with the imports given", () => {
		const generated = generate(byModule, spec, {
			imports: {
				functions: { double: { from: "./math" }, inc: { from: "./math" } },
				pipes: { totals: { from: "./totals" } },
				retryWhen: { transient: { from: "./retry" } },
			},
			exportName: "numbers",
		});
		expect(generated.ok && generated.code).toContain("pipe<");
		expect(generated.ok && generated.code).toContain('from "./math"');
		expect(generated.ok && generated.code).toContain("export const numbers");
	});

	test("an invalid spec is refused with its issues", () => {
		const refused = generate(byModule, unknownName);
		expect(!refused.ok && refused.issues[0]?.code).toBe("unknown_function");
	});

	test("a name without an import is refused with the message of toTypeScript", () => {
		const refused = generate(byModule, spec);
		expect(refused).toEqual({
			ok: false,
			issues: [],
			message: expect.stringContaining("no import for"),
		});
	});
});

describe("readExpr", () => {
	test("text becomes the tree; a syntax error is a message", () => {
		expect(readExpr("$total > 100 && $user.vip")).toEqual({
			ok: true,
			expr: { and: [{ gt: ["$total", 100] }, "$user.vip"] },
		});
		const bad = readExpr("$total >");
		expect(bad.ok).toBe(false);
		expect(!bad.ok && bad.message).not.toBe("");
	});
});
