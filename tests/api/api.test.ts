import { expect, test } from "bun:test";
import { ENTRIES, loadSurface } from "./surface";

const SNAPSHOT = new URL("./api.snapshot.txt", import.meta.url).pathname;

/**
 * Section 2b budget per entry: values and the types the user must name. A new export needs a line in its
 * commit saying why it cannot be an option of an export that already exists.
 * 0.5: RunOutcome (what start() gives) took the place of EsteiraErrorCode in the root, which is
 * `EsteiraError["code"]` for whoever needs to name it.
 * 0.6: @esteira/core/durable, as section 2b planned it: createEngine and the five port types a host implements or
 * reads. Engine, Trigger, Command and Reply stay reachable (ReturnType<typeof createEngine>,
 * Parameters<Transport["request"]>[0]) rather than take a slot.
 * 0.6: @esteira/core/testing grows from 4 to 9 values (and 7 to 9 types): the in-memory references memoryStore,
 * memoryEvents and manualScheduler (one per port a host may swap, none of them an option of an existing
 * helper) and the suites runStoreContract and schedulerContract that check a real store against them. The
 * plan counted six values (walker, manualClock, deferred, recordEvents, memoryStore, runStoreContract); the
 * other three follow from the ports having three implementable shapes. Types: ManualScheduler (its due and
 * fireDue are the point) and ContractApi (the { describe, test, expect } a suite takes).
 * 0.9: @esteira/core/testing grows from 9 to 10 values: eventStoreContract, the suite for the third port a host
 * implements (RunStore and Scheduler already have one); it cannot be an option of the other two suites.
 * 0.7: @esteira/core/observe grows from 3 to 5 values: applyEvent, the pure reducer of the monitor, and
 * createRunView, which builds the pending view it folds into; a UI keeps a RunView of its own from the events
 * (a live stream) and neither fits as an option of monitor(), which owns its state. @esteira/core/spec grows from 2
 * to 3 values: specSchema, the JSON Schema of PipeSpec, for editors that check a spec without the library.
 * Description stays a type of @esteira/core/observe: RunView, the type applyEvent and createRunView work on, holds
 * its tree, so a host needs the type to call createRunView(pipe.describe()).
 * 0.10: @esteira/core/spec grows from 3 to 4 values: fromJSON leaves `pipe` (it was pipe.fromJSON) so that a
 * program that declares pipes only in TypeScript does not bundle the spec validator and builder. The root
 * keeps its 4 values. Its type is `typeof fromJSON`, so it takes no type slot.
 */
const BUDGET: Record<string, { values: number; types: number }> = {
	"@esteira/core": { values: 4, types: 12 },
	"@esteira/core/observe": { values: 5, types: 3 },
	"@esteira/core/spec": { values: 4, types: 4 },
	"@esteira/core/durable": { values: 1, types: 5 },
	"@esteira/core/testing": { values: 10, types: 9 },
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
