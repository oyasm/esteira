import { expect, test } from "bun:test";
import { ENTRIES, loadSurface } from "./surface";

const SNAPSHOT = new URL("./api.snapshot.txt", import.meta.url).pathname;

/** Section 2b budget per entry: root values and types the user must name. */
const BUDGET: Record<string, { values: number; types: number }> = {
	esteira: { values: 4, types: 12 },
	"esteira/testing": { values: 6, types: Number.POSITIVE_INFINITY },
};

/**
 * Off until agent G2 shrinks the root surface to the budget; then it is switched on and the
 * test fails whenever an entry exceeds BUDGET.
 */
const BUDGET_ENFORCED = false;

function render(): string {
	const { exports } = loadSurface();
	const sections = Object.keys(ENTRIES).map((entry) => {
		const lines = exports
			.filter((e) => e.entry === entry)
			.map((e) => (e.kind === "value" ? `value ${e.name}` : `type ${e.name}`))
			.sort();
		return `# ${entry}\n${lines.join("\n")}\n`;
	});
	return sections.join("\n");
}

test("public API matches api.snapshot.txt (UPDATE_API=1 rewrites it)", async () => {
	const actual = render();
	if (process.env.UPDATE_API === "1") await Bun.write(SNAPSHOT, actual);
	expect(actual).toBe(await Bun.file(SNAPSHOT).text());
});

test.skipIf(!BUDGET_ENFORCED)("each entry stays within its budget", () => {
	const { exports } = loadSurface();
	for (const [entry, budget] of Object.entries(BUDGET)) {
		const mine = exports.filter((e) => e.entry === entry);
		expect(mine.filter((e) => e.kind === "value").length).toBeLessThanOrEqual(
			budget.values,
		);
		expect(mine.filter((e) => e.kind === "type").length).toBeLessThanOrEqual(
			budget.types,
		);
	}
});
