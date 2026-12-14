import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ROOT } from "../../scripts/groups";
import {
	compatProblems,
	currentVersion,
	lastStableTag,
	parseVersion,
	STABLE_SNAPSHOTS,
	snapshotAt,
} from "./compat";

const before = "# @esteira/core\ntype Pipe\nvalue pipe\n";

describe("compatProblems", () => {
	test("a removed name needs a major", () => {
		const after = "# @esteira/core\nvalue pipe\n";
		expect(compatProblems("f", before, after, [1, 0, 0], [1, 1, 0])).toEqual([
			"f: removed without a major (1.0.0 → 1.1.0): type Pipe",
		]);
		expect(compatProblems("f", before, after, [1, 0, 0], [2, 0, 0])).toEqual(
			[],
		);
	});

	test("an added name needs a minor; between releases it waits for one", () => {
		const after = `${before}value codec\n`;
		expect(compatProblems("f", before, after, [1, 0, 0], [1, 0, 1])).toEqual([
			"f: added in a patch (1.0.0 → 1.0.1), it needs a minor: value codec",
		]);
		expect(compatProblems("f", before, after, [1, 0, 0], [1, 1, 0])).toEqual(
			[],
		);
		expect(compatProblems("f", before, after, [1, 0, 0], [1, 0, 0])).toEqual(
			[],
		);
	});
});

// Active from the tag v1.0.0 on: before it, the surface may still change.
const tag = lastStableTag();
test.skipIf(tag === undefined)(
	`the stable API keeps semver against ${tag ?? "the last stable tag"}`,
	async () => {
		const from = parseVersion((tag as string).replace(/^v/, ""));
		const to = parseVersion(await currentVersion());
		const problems: string[] = [];
		for (const file of STABLE_SNAPSHOTS) {
			const now = await Bun.file(join(ROOT, file)).text();
			problems.push(
				...compatProblems(file, snapshotAt(tag as string, file), now, from, to),
			);
		}
		expect(problems).toEqual([]);
	},
);
