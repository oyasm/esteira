import { expect, test } from "bun:test";
import { ENTRIES, loadSurface } from "./surface";

const SNAPSHOT = new URL("./api.snapshot.txt", import.meta.url).pathname;

/**
 * Section 2b budget per entry: values and the types the user must name. A new export needs a line in its
 * commit saying why it cannot be an option of an export that already exists.
 * 0.5: RunOutcome (what start() gives) took the place of EsteiraErrorCode in the root, which is
 * `EsteiraError["code"]` for whoever needs to name it.
 * 0.6: esteira/durable, as section 2b planned it: createEngine and the five port types a host implements or
 * reads. Engine, Trigger, Command and Reply stay reachable (ReturnType<typeof createEngine>,
 * Parameters<Transport["request"]>[0]) rather than take a slot.
 * 0.6: esteira/testing grows from 4 to 9 values (and 7 to 9 types): the in-memory references memoryStore,
 * memoryEvents and manualScheduler (one per port a host may swap, none of them an option of an existing
 * helper) and the suites runStoreContract and schedulerContract that check a real store against them. The
 * plan counted six values (walker, manualClock, deferred, recordEvents, memoryStore, runStoreContract); the
 * other three follow from the ports having three implementable shapes. Types: ManualScheduler (its due and
 * fireDue are the point) and ContractApi (the { describe, test, expect } a suite takes).
 */
const BUDGET: Record<string, { values: number; types: number }> = {
	esteira: { values: 4, types: 12 },
	"esteira/observe": { values: 3, types: 3 },
	"esteira/spec": { values: 2, types: 4 },
	"esteira/durable": { values: 1, types: 5 },
	"esteira/testing": { values: 9, types: 9 },
};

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

test("each entry stays within its budget", () => {
	const { exports } = loadSurface();
	expect(Object.keys(BUDGET).sort()).toEqual(Object.keys(ENTRIES).sort());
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
