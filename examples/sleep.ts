/**
 * A durable sleep: a trial that sends a reminder three days after sign-up and ends the trial on the day the
 * user chose. Nothing sleeps in the process: each sleep suspends the run, the engine schedules a "wake" job,
 * and firing the due jobs resumes it. The clock and the scheduler are the manual ones of the testing entry,
 * so the three days pass at once.
 *
 *   bun examples/sleep.ts
 */

import { createEngine } from "../src/durable/index";
import { pipe } from "../src/index";
import {
	manualClock,
	manualScheduler,
	memoryStore,
} from "../src/testing/index";

const DAY = 86_400_000;
const day = (ms: number) => `day ${(ms / DAY).toFixed(1)}`;

const trial = pipe<{ email: string; endsAt: number }, string>("trial")(
	{ welcome: (s) => `welcome sent to ${s.input.email}` },
	{ wait3: { sleep: { for: 3 * DAY } } },
	{ reminder: (s) => `reminder sent on ${day(s.wait3)}` },
	{ untilEnd: { sleep: { until: (s) => s.input.endsAt } } },
	{ end: (s) => `trial ended on ${day(s.untilEnd)} (${s.reminder})` },
);

const clock = manualClock(0);
const scheduler = manualScheduler();
const engine = createEngine({
	pipes: { trial },
	store: memoryStore(),
	scheduler,
	clock,
});

const run = await engine.start("trial", {
	email: "ana@example.com",
	endsAt: 7 * DAY,
});
const show = async (when: string) => {
	const record = await engine.get(run.runId);
	const waits = record?.waits.map(
		(w) => `${w.path} until ${day(w.until ?? 0)}`,
	);
	console.log(
		`${when.padEnd(8)} ${record?.status}${waits?.length ? `: ${waits.join(", ")}` : ""}${record?.status === "ok" ? `: ${record.output}` : ""}`,
	);
};

await show(day(clock.now()));
for (const next of [1, 3, 5, 7]) {
	await clock.advance(next * DAY - clock.now());
	await scheduler.fireDue(engine, clock.now());
	await show(day(clock.now()));
}
