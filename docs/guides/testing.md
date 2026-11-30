# Testing

`@esteira/core/testing` returns plain data and has no matchers of its own, so it works with bun:test, vitest and jest.

```ts
import { deferred, manualClock, recordEvents, walker } from "@esteira/core/testing";
```

**`walker(pipe, input, options?)`** runs one top-level stage at a time:

```ts
const w = walker(checkout, { userId: "u1" });
const step = await w.next(); // { path: "user", output, state, done: false }
await w.until("payment"); // stops before payment (any path, nested ones too)
w.state.orders; // typed; undefined until the step ran
w.trail; // nodes already ended
```

`next()` on a parallel stage returns the group path and a record of the branch outputs; a failing step makes `next()` reject with the original error. Options (observers, capture, `replace`, clock) go to the run. A sync pipe cannot pause in the middle of a run: the first call runs it whole (every side effect and every event happens then), and `next()` and `until()` replay what was recorded, with the same API.

**`runFrom(path, state)`** starts a run at a top-level step, with the state typed by `StateAt`:

```ts
const state: StateAt<typeof checkout, "payment"> = {
	input,
	user,
	profile,
	orders,
	review: undefined,
};
await checkout.runFrom("payment", state);
```

Unlike `resume`, it needs no snapshot, checks no version and applies no codec. A parallel branch starts its whole group.

**Durable references and contract suites.** For tests and development of `@esteira/core/durable` (never production: nothing survives the process), `memoryStore()` (RunStore), `memoryEvents()` (EventStore) and `manualScheduler()` (Scheduler, with `due(now)` and `fireDue(engine, now)`, which can deliver a job twice) implement the ports. `runStoreContract(make, api?)`, `eventStoreContract(make, api?)` and `schedulerContract(make, api?)` register the cases a real store, event store or scheduler must pass (create, idempotency key, compare-and-set under two concurrent updates, findWait, pagination, defensive copies; for events, order, `after`, isolation and concurrent appends); `api` is `{ describe, test, expect }` of your runner, or omitted to use its globals (vitest with globals, jest).

```ts
import { describe, expect, test } from "bun:test";
import { runStoreContract } from "@esteira/core/testing";

runStoreContract(() => new PostgresRunStore(pool), { describe, test, expect });
```

**`replace`** swaps nodes by path, with typed paths:

```ts
await checkout.run(input, {
	replace: { "payment:card/capture": () => ({ id: "fake" }) },
});
```

**`manualClock(start?)`** drives retry delays and timeouts without real waits:

```ts
const clock = manualClock();
const run = checkout.run(input, { clock });
await clock.advance(199); // the retry has not started yet
await clock.advance(1); // now it has
await clock.runAll(); // fires every pending timer
clock.pending; // timers still waiting
```

It uses only microtasks between timers, so it keeps working under the fake timers of vitest and jest.

**`deferred()`** stops a step in the middle of a run, so you can ask the monitor where it is:

```ts
const raw = deferred<Raw>();
const run = checkout.run(input, {
	observers: [live],
	runId: "r",
	replace: { "profile/raw": () => raw.promise },
});
live.current("r"); // ["profile/raw", ...]
raw.resolve(value);
```

**`recordEvents()`** is an observer that keeps every event: `rec.events`, `rec.of("node:end")` (narrowed by type), `rec.clear()`.

## A complete example

```ts
import { expect, test } from "bun:test";
import { manualClock, recordEvents } from "@esteira/core/testing";

test("the charge is retried after 200 ms", async () => {
	let calls = 0;
	const flaky = pipe<number, string>("flaky")({
		call: {
			run: () => {
				if (++calls < 2) throw new Error("declined");
				return "ok";
			},
			retry: { times: 1, delay: 200 },
		},
	});
	const clock = manualClock();
	const events = recordEvents();
	const run = flaky.run(1, { clock, observers: [events] });
	await clock.advance(199);
	expect(calls).toBe(1); // the retry has not started
	await clock.advance(1);
	expect(await run).toBe("ok");
	expect(events.of("node:retry")).toHaveLength(1);
});
```
