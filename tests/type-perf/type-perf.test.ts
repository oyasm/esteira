/**
 * Type cost of declaring pipes (`bun run test:type-perf`, which builds dist/ first).
 *
 * Limits of the approved declaration form (plano-mestre, "Reconciliação"), for twelve mixed stages:
 * at most 60,000 instantiations checking the source, 35,000 as a consumer of the .d.ts, and 0.5 s of check.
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
	// 2026-11-30: check59.cjs mapped "esteira" while the cases import "@esteira/core", so TS 5.9 had resolved dist/ by
	// self-reference in source mode too (605 / 20,336 / 27,450 / 18,532). With the mapping fixed (`resolved` is asserted)
	// it reads the source: 27,306 / 42,108 / 48,933 / 41,986, still under TS 7, so the ceilings below do not change.
	// Measured on 2026-11-29 (TS 7 is the larger): 29,719 / 49,846 / 55,692 / 47,023. The source mode checks
	// the library's own modules too. "twelve stages mixed" is capped at the 60,000 limit (55,692 + 10% is over).
	source: {
		"one stage": 32_700,
		"twelve stages plain": 54_800,
		"twelve stages mixed": 60_000,
		checkout: 51_700,
	},
	// Measured on 2026-11-29 (TS 7): 592 / 20,719 / 26,565 / 17,901.
	package: {
		"one stage": 700,
		"twelve stages plain": 22_800,
		"twelve stages mixed": 29_200,
		checkout: 19_700,
	},
};

const LIMIT: Record<Mode, number> = { source: 60_000, package: 35_000 };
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
			`${key.padEnd(30)} TS5.9 ${String(found.ts59.instantiations).padStart(7)} inst ${found.ts59.ms.toFixed(0).padStart(5)} ms | TS7 ${String(found.ts7.instantiations).padStart(7)} inst ${found.ts7.ms.toFixed(0).padStart(5)} ms`,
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
	});
}

afterAll(() => {
	console.log(
		`\nType cost (limits: source ${LIMIT.source}, package ${LIMIT.package} inst, ${LIMIT_MS} ms)\n${rows.join("\n")}`,
	);
});
