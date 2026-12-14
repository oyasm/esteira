/**
 * Type cost of declaring pipes (`bun run test:type-perf`, which builds dist/ first).
 *
 * Limits of the approved declaration form (plano-mestre, "Reconciliação"), for twelve mixed stages:
 * at most 60,000 instantiations checking the source, 35,000 as a consumer of the .d.ts, and 0.5 s of check.
 * For twenty-four mixed stages in two calls (`.pipe(...)`, docs/plans/prova-encadeamento): at most 70,000 and 0.5 s.
 * `CEILING` keeps each case at today's cost (measured plus 10%, with the date): lower it when a change
 * makes the types cheaper; raising it is a reviewed decision.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cases } from "./cases";
import { type Cost, type Mode, measure7, measure59 } from "./harness";

if (!existsSync(join(import.meta.dir, "../../dist/index.d.ts"))) {
	throw new Error("dist/ is missing: run `bun run test:type-perf`.");
}

/** Instantiations, the most of TS 5.9 and TS 7: measured plus 10%. */
const CEILING: Record<Mode, Record<string, number>> = {
	// 2026-11-30, the chained form (docs/plans/prova-encadeamento): the guard of repeated keys moved from the constraint
	// of each stage (Guard<S>, a mapped type over the whole state) to Check, which made every case cheaper; the output
	// is now inferred. Measured (TS 7 is the larger): 8,803 / 20,293 / 28,611 / 23,702, and 57,322 / 69,660 / 29,359
	// for the chained cases. Before: 27,946 / 47,675 / 54,710 / 45,745 (TS 7, the same day).
	source: {
		// 2026-12-14 (Standard Schema): 9,314 (TS 5.9) / 9,938 (TS 7), from the new source the check reads
		// (src/domain/schema.ts and the schema branches); the package case did not move (701).
		"one stage": 10_900,
		"twelve stages plain": 22_400,
		// 2026-12-14 (1.0: the sleep node shape joins NodeV): 29,679 (TS 5.9) / 31,636 (TS 7).
		"twelve stages mixed": 34_800,
		checkout: 26_100,
		// 2026-12-14 (1.0: retry.until, Standard Schema, settle on a node): 60,988 (TS 5.9) / 63,101 (TS 7), from
		// 61,849 before; still under LIMIT_CHAINED.
		"twenty-four chained mixed": 69_400,
		"thirty-six chained plain": 76_700,
		"chained checkout types": 32_300,
		// 2026-12-01 (docs/plans/prova-needs): 10,179 (TS 5.9) / 10,827 (TS 7).
		"parallel with needs": 12_000,
	},
	// Measured on 2026-11-30 (the larger of TS 5.9 and TS 7): 670 / 12,160 / 20,645 / 15,803, and 49,357 / 61,528 /
	// 21,768. Before: 605 / 20,336 / 27,533 / 18,635; "one stage" rose by the inferred output (65 instantiations).
	package: {
		"one stage": 800,
		"twelve stages plain": 13_400,
		"twelve stages mixed": 22_800,
		checkout: 17_400,
		// 2026-12-14 (1.0: retry.until, schemas, settle on a node, the sleep shape): 54,032 / 54,401 (TS 7).
		"twenty-four chained mixed": 59_800,
		"thirty-six chained plain": 67_700,
		"chained checkout types": 24_000,
		// 2026-12-01 (docs/plans/prova-needs): 2,663 (TS 5.9) / 2,661 (TS 7).
		"parallel with needs": 3_000,
	},
};

const LIMIT: Record<Mode, number> = { source: 60_000, package: 35_000 };
const LIMIT_CHAINED = 70_000;
const LIMIT_MS = 500;
const timeout = 120_000;

const rows: string[] = [];
const costs = new Map<string, { ts59: Cost; ts7: Cost }>();
function cost(name: string, code: string, mode: Mode) {
	const key = `${mode}: ${name}`;
	let found = costs.get(key);
	if (!found) {
		found = {
			ts59: measure59(name, code, mode),
			ts7: measure7(name, code, mode),
		};
		costs.set(key, found);
		rows.push(
			`${key.padEnd(36)} TS5.9 ${String(found.ts59.instantiations).padStart(7)} inst ${found.ts59.ms.toFixed(0).padStart(5)} ms | TS7 ${String(found.ts7.instantiations).padStart(7)} inst ${found.ts7.ms.toFixed(0).padStart(5)} ms`,
		);
	}
	return found;
}

for (const mode of ["source", "package"] as const) {
	describe(`${mode} mode`, () => {
		for (const { name, code } of cases) {
			test(
				`${name} compiles without errors and stays under its ceiling`,
				() => {
					const { ts59, ts7 } = cost(name, code, mode);
					expect(ts59.errors).toEqual([]);
					expect(ts59.resolved).toBe(true);
					expect(ts7.errors).toEqual([]);
					const ceiling = CEILING[mode][name];
					if (ceiling === undefined) throw new Error(`no ceiling for ${name}`);
					expect(
						Math.max(ts59.instantiations, ts7.instantiations),
					).toBeLessThanOrEqual(ceiling);
				},
				timeout,
			);
		}
		test(
			"twelve stages mixed meets the limits of the declaration form",
			() => {
				const mixed = cases.find((c) => c.name === "twelve stages mixed");
				if (!mixed) throw new Error("missing case");
				const { ts59, ts7 } = cost(mixed.name, mixed.code, mode);
				expect(
					Math.max(ts59.instantiations, ts7.instantiations),
				).toBeLessThanOrEqual(LIMIT[mode]);
				// Wall time depends on machine load. TS 7 is the project compiler and gates the limit; the TS 5.9
				// time (JS API, about ten times slower) is reported, and enforced only with TYPE_PERF_STRICT=1.
				expect(ts7.ms).toBeLessThanOrEqual(LIMIT_MS);
				if (process.env.TYPE_PERF_STRICT === "1") {
					expect(ts59.ms).toBeLessThanOrEqual(LIMIT_MS);
				}
			},
			timeout,
		);
		test(
			"twenty-four chained mixed meets the limits of the chained form",
			() => {
				const chained = cases.find(
					(c) => c.name === "twenty-four chained mixed",
				);
				if (!chained) throw new Error("missing case");
				const { ts59, ts7 } = cost(chained.name, chained.code, mode);
				expect(
					Math.max(ts59.instantiations, ts7.instantiations),
				).toBeLessThanOrEqual(LIMIT_CHAINED);
				expect(ts7.ms).toBeLessThanOrEqual(LIMIT_MS);
			},
			timeout,
		);
	});
}

afterAll(() => {
	console.log(
		`\nType cost (limits: source ${LIMIT.source}, package ${LIMIT.package} inst, ${LIMIT_MS} ms)\n${rows.join("\n")}`,
	);
});
