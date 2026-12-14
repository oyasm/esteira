import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ALL_MEMBERS, GROUPS, ROOT, readManifest } from "./groups";
import {
	changelogSection,
	closeChangelog,
	nextVersion,
	pendingBump,
	rangeFor,
	withVersionConstant,
} from "./release-lib";

describe("nextVersion", () => {
	test("bumps major, minor and patch", () => {
		expect(nextVersion("0.9.0", "major")).toBe("1.0.0");
		expect(nextVersion("0.9.3", "minor")).toBe("0.10.0");
		expect(nextVersion("1.2.3", "patch")).toBe("1.2.4");
	});

	test("gives a prerelease of the next channel with --pre", () => {
		expect(nextVersion("0.9.0", "major", 7)).toBe("1.0.0-next.7");
		expect(nextVersion("0.9.0", "minor", 0)).toBe("0.10.0-next.0");
	});

	test("refuses a prerelease as the current version and a bad number", () => {
		expect(() => nextVersion("1.0.0-next.1", "minor")).toThrow();
		expect(() => nextVersion("1.0.0", "minor", -1)).toThrow();
		expect(() => nextVersion("1.0.0", "minor", Number.NaN)).toThrow();
	});
});

test("the stable group previews 1.0.0 while in 0.x, then minors; experimental previews minors", () => {
	expect(pendingBump("stable", "0.9.0")).toBe("major");
	expect(pendingBump("stable", "1.0.0")).toBe("minor");
	expect(pendingBump("experimental", "0.9.0")).toBe("minor");
});

test("a release range is a caret, a prerelease range is exact", () => {
	expect(rangeFor("1.0.0")).toBe("^1.0.0");
	expect(rangeFor("1.0.0-next.3")).toBe("1.0.0-next.3");
});

test("withVersionConstant sets VERSION and refuses a file without it", () => {
	expect(
		withVersionConstant('export const VERSION = "0.9.0";\n', "1.0.0"),
	).toBe('export const VERSION = "1.0.0";\n');
	expect(() => withVersionConstant("export const X = 1;", "1.0.0")).toThrow();
});

describe("changelog", () => {
	const text = [
		"# Changelog",
		"",
		"## Unreleased",
		"",
		"- a change",
		"",
		"## Unreleased (0.7)",
		"",
		"- old",
		"",
		"## 0.9.0 (2026-12-14)",
		"",
		"- before",
		"",
	].join("\n");

	test("close renames only the bare Unreleased heading", () => {
		const closed = closeChangelog(text, "1.0.0", "2027-01-02");
		expect(closed).toContain("## 1.0.0 (2027-01-02)\n\n- a change");
		expect(closed).toContain("## Unreleased (0.7)");
		expect(closed).not.toMatch(/^## Unreleased$/m);
	});

	test("close refuses a missing or empty Unreleased section", () => {
		expect(() =>
			closeChangelog("# Changelog\n\n## 0.9.0\n- x\n", "1.0.0", "d"),
		).toThrow("no");
		expect(() =>
			closeChangelog(
				"# Changelog\n\n## Unreleased\n\n## 0.9.0\n- x\n",
				"1.0.0",
				"d",
			),
		).toThrow("empty");
	});

	test("section gives the body of a version", () => {
		expect(changelogSection(text, "0.9.0")).toBe("- before");
		const closed = closeChangelog(text, "1.0.0", "2027-01-02");
		expect(changelogSection(closed, "1.0.0")).toBe("- a change");
		expect(() => changelogSection(text, "2.0.0")).toThrow();
	});
});

describe("groups", () => {
	test("cover every package of the repository, once", () => {
		const dirs = readdirSync(join(ROOT, "packages"), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => `packages/${entry.name}`)
			.sort();
		const listed = ALL_MEMBERS.map((member) => member.dir);
		expect(new Set(listed).size).toBe(listed.length);
		expect(listed.filter((dir) => dir !== ".").sort()).toEqual(dirs);
		expect(listed).toContain(".");
	});

	test("no stable package depends on an experimental one", async () => {
		const experimental = new Set(
			GROUPS.experimental.members.map((m) => m.name),
		);
		for (const member of GROUPS.stable.members) {
			const manifest = await readManifest(member);
			const deps = Object.keys({
				...manifest.dependencies,
				...manifest.peerDependencies,
			});
			expect(deps.filter((name) => experimental.has(name))).toEqual([]);
		}
	});

	test("a package is published after the packages of the repository it imports", async () => {
		const order = ALL_MEMBERS.map((member) => member.name);
		for (const member of ALL_MEMBERS) {
			const manifest = await readManifest(member);
			for (const dep of Object.keys({
				...manifest.dependencies,
				...manifest.peerDependencies,
			}))
				if (order.includes(dep))
					expect(order.indexOf(dep)).toBeLessThan(order.indexOf(member.name));
		}
	});
});
