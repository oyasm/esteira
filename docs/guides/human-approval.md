# Human approval: wait, start and signal

Some flows must stop and ask somebody: a refund over a limit, a manual review, a callback from another system. In Esteira that is a `wait` node. The run stops there, hands you plain data to store, and continues when a signal for that wait arrives, minutes or days later, possibly in another process.

This guide covers the core API (`start`, `resume` with `signals`). To keep runs, tokens and deadlines in a store for you, see [durable ports](durable-ports.md); to approve from a screen, see the dashboard in [observability](observability.md#dashboard).

A `wait` node stops the run until somebody answers it: an approval, a reply from another system, a callback. Like the other nodes it is an object literal, with no helper:

```ts
type Decision = { approved: boolean; by: string };

const refunds = pipe<{ orderId: string; amount: number }, string>("refunds")(
	{ order: (s) => loadOrder(s.input.orderId) },
	{
		approval: {
			wait: {
				data: (s) => ({ orderId: s.order.id, amount: s.input.amount }), // what the host is told
				validate: (raw) => parseDecision(raw), // the payload, checked: its return type is the type of the step
				deadline: 24 * 60 * 60 * 1000, // ms; only data for the host
			},
		},
	},
	{ refund: (s) => (s.approval.approved ? issueRefund(s.order) : "refused") }, // s.approval: Decision
);
```

- **Without a signal** the wait ends `"suspended"` (`node:end`, `⏸` in `renderTree`). What does not depend on it goes on: the other branches of a `parallel` and the other items of a `map` run to their end (or suspend too); the next stages of the same level do not run. Then the run stops, with `run:end` `"suspended"`.
- **`run()`** rejects with `EsteiraError` `"suspended"`; `details.snapshot` is the snapshot to resume from and `details.waits` lists `{ path, token, data?, deadline? }` per wait (`token` is random, `deadline` is the time of the suspension on the run clock plus the declared ms). The snapshot is built even without `onSnapshot` (and handed to `onSnapshot` too, as the last one), with the waits in `snapshot.suspended`.
- **`pipe.start(input, options)`** runs like `run` but never rejects (a sync pipe never throws): it gives a `RunOutcome`, `{ status: "ok", output }`, `{ status: "suspended", snapshot, waits }` or `{ status: "error", error, snapshot? }`, for hosts that keep control flow out of exceptions.
- **`pipe.resume(snapshot, { signals })`** answers waits by path or by token: `{ signals: { approval: payload } }` or `{ signals: { [token]: payload } }`. The payload goes through `validate` (without it the payload is the output, typed `unknown`). A wait still without a signal suspends again with the same token, data and deadline; a signal for a path or token that is not waiting is `EsteiraError` `"snapshot-mismatch"` with reason `"signal"`.
- **A payload `validate` refuses refuses the signal.** Every payload goes through its `validate` before any step runs; when one throws (or rejects), `resume` rejects (a sync pipe throws) with that same error, `failureOf(error)` gives `{ path: <the wait>, phase: "signal" }`, nothing ran, nothing was compensated, and the snapshot you hold is still valid: the run still waits, and you can resume it again with a better payload. With signals for several waits, one refused payload refuses them all.
- Inside a map, each item has its own wait (`"lines/~2/check"`); answer the ones you have and resume again for the rest.
- A wait is allowed in `pipe.sync` (it suspends without a promise; `data` and `validate` must be sync). It has no policy keys; retries never repeat a suspension, and a branch of a group with `settle` that suspends is not an outcome.
- The library never sleeps on `deadline`: scheduling a reminder or an expiry is up to the host.

```ts
const outcome = await refunds.start({ orderId: "o1", amount: 30 });
if (outcome.status === "suspended") {
	await store.save(outcome.snapshot, outcome.waits); // plain data
	// later, when somebody decides:
	const answer = await refunds.resume(await store.load("o1"), {
		signals: { approval: { approved: true, by: "ana" } },
	});
}
```

In JSON a wait is `{ "wait": { "data"?: Template, "validate"?: "<name in registry.functions>", "deadline"?: number } }`.

## Over a durable engine

With `createEngine` (see [durable ports](durable-ports.md)) the same flow needs no snapshot handling on your side: `engine.start` stores the suspended run, and `engine.signal` answers it by token or by `{ runId, path }`:

```ts
const run = await engine.start("refunds", { orderId: "o1", amount: 30 });
if (run.status === "suspended") {
	await engine.signal({ token: run.waits[0].token }, { approved: true, by: "ana" });
}
```

A payload that `validate` refuses makes `engine.signal` reject with the error of `validate` and writes nothing: the record stays `"suspended"` at the same revision, with the same waits, ready for another signal. Over `engine.handle` it is a reply of type `"error"` with `details: { phase: "signal", path }`, which `@esteira/http` answers with 422.

A second signal for a wait that was already answered rejects with `EsteiraError` `"conflict"` (reason `"status"`), so a webhook delivered twice does not run the step twice. When a wait has a `deadline`, the engine schedules a `"deadline"` job; the host calls `engine.fire(job)` when it is due and the run is cancelled (compensated) if it still waits.
