// An exported 24-stage chained pipe (and a classic 12-stage one, for comparison), for the .d.ts emission check of
// run.cjs ("dts"). "@esteira/core" is mapped to src/index.ts there.
import { pipe } from "@esteira/core";
type Orders = { method: "pix" | "card"; total: number };
const pay = pipe<Orders, { ok: boolean }>("pay")({ auth: (s) => s.input.total > 0 }, { capture: (s) => ({ ok: s.auth }) });
export const long = pipe<number>("long")(
	{ s1: (s) => s.input + 1 },
	{ parallel: { s2: { pipe: pay, from: (s) => ({ method: "pix" as const, total: s.s1 }) }, s2b: async (s) => s.s1 } },
	{ s3: { when: (s) => s.s2.ok, run: (s) => s.s2b } },
	{ s4: { strategy: (s) => (s.s2b > 0 ? "a" : "b"), cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } } } },
	{ s5: { run: (s) => new Date(s.s4), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s6: (s) => s.s5.getTime() },
	{ s7: (s) => s.s6 + 1 },
	{ parallel: { s8: { pipe: pay, from: (s) => ({ method: "pix" as const, total: s.s7 }) }, s8b: async (s) => s.s7 } },
	{ s9: { when: (s) => s.s8.ok, run: (s) => s.s8b } },
	{ s10: { strategy: (s) => (s.s8b > 0 ? "a" : "b"), cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } } } },
	{ s11: { run: (s) => new Date(s.s10), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s12: (s) => s.s11.getTime() },
).pipe(
	{ s13: (s) => s.s12 + 1 },
	{ parallel: { s14: { pipe: pay, from: (s) => ({ method: "pix" as const, total: s.s13 }) }, s14b: async (s) => s.s13 } },
	{ s15: { when: (s) => s.s14.ok, run: (s) => s.s14b } },
	{ s16: { strategy: (s) => (s.s14b > 0 ? "a" : "b"), cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } } } },
	{ s17: { run: (s) => new Date(s.s16), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s18: (s) => s.s17.getTime() },
	{ s19: (s) => s.s18 + 1 },
	{ parallel: { s20: { pipe: pay, from: (s) => ({ method: "pix" as const, total: s.s19 }) }, s20b: async (s) => s.s19 } },
	{ s21: { when: (s) => s.s20.ok, run: (s) => s.s20b } },
	{ s22: { strategy: (s) => (s.s20b > 0 ? "a" : "b"), cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } } } },
	{ s23: { run: (s) => new Date(s.s22), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s24: (s) => s.s23.getTime() },
);
export const classic = pipe<number>("classic")(
	{ s1: (s) => s.input + 1 },
	{ parallel: { s2: { pipe: pay, from: (s) => ({ method: "pix" as const, total: s.s1 }) }, s2b: async (s) => s.s1 } },
	{ s3: { when: (s) => s.s2.ok, run: (s) => s.s2b } },
	{ s4: { strategy: (s) => (s.s2b > 0 ? "a" : "b"), cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } } } },
	{ s5: { run: (s) => new Date(s.s4), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s6: (s) => s.s5.getTime() },
	{ s7: (s) => s.s6 + 1 },
	{ parallel: { s8: { pipe: pay, from: (s) => ({ method: "pix" as const, total: s.s7 }) }, s8b: async (s) => s.s7 } },
	{ s9: { when: (s) => s.s8.ok, run: (s) => s.s8b } },
	{ s10: { strategy: (s) => (s.s8b > 0 ? "a" : "b"), cases: { a: (s) => 1, b: { run: (s) => 2, retry: { times: 1 } } } } },
	{ s11: { run: (s) => new Date(s.s10), encode: (v: Date) => v.getTime(), decode: (x: number) => new Date(x) } },
	{ s12: (s) => s.s11.getTime() },
);
