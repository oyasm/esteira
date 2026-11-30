# Compensation (saga)

A step that changes the world (holds a seat, charges a card) can say how to take it back: `undo`. When the run fails after the step completed, the run calls the undo of every completed node, **last completed first**, and then rejects with the original error:

```ts
type Charge = { id: string; amount: number };

const booking = pipe<Trip, Ticket>("booking")(
	{ seat: { run: (s) => holdSeat(s.input), undo: (seat: Seat) => releaseSeat(seat) } },
	{ charge: { run: (s) => chargeCard(s.input.card, s.seat.price), undo: (c: Charge, s) => refund(c.id, s.input.card) } },
	{ ticket: (s) => issueTicket(s.seat, s.charge) }, // throws: refund, then releaseSeat, then the run rejects
);
```

- **Where:** `undo` is a key of `{ run, ...policy }`, of `{ when, run, ...policy }` (called only if the target ran), of `{ pipe, from }`, of a strategy case, and of the `run` of a map (`{ map, run: { run, undo } }`: one undo per item that completed). It gets `(output, state, ctx)`: the output of the node, the state of its level, and a ctx with `path`, `runId`, `index` in a map item, and a `signal` of its own that is never aborted.
- **Types:** annotate the output (`(c: Charge) => ...`) or pass a declared function; it is checked against the output of `run`, and the state is inferred. In a map item annotate the state too (`(t: Ticket, s: { input: Passenger }) => ...`), as in its `run`. In `pipe.sync` the undo must be synchronous (a promise is a type error, and an `EsteiraError` `"sync-violation"` in `compensation`).
- **What is undone:** every node with an undo whose last ending was `ok` (or `restored`, after `resume`), in reverse order of completion: inside nested pipes (the inner steps and the mounted pipe each with their own), the branches of a `parallel` and the items of a `map`, one at a time. A node that failed, was skipped, or failed in a group with `settle` (it never completed) is not undone.
- **Retry:** before the next attempt of a node with `retry`, the run undoes what the failed attempt completed below it (last first), so every attempt starts from a clean slate; if the run fails later, the last attempt is undone with the rest. A failed undo there goes to `failureOf(error).compensation` too.
- **Late completions:** a branch of a failing `parallel`, an item of a failing `map` with `concurrency`, or a node inside an attempt that timed out may ignore its signal and complete after the failure. Its result is dropped, but its effect happened: before compensating, the run waits for the work it had already started (never for queued items, which do not start) and undoes what completed. So a node that never settles holds the failure of the run back: honour `ctx.signal` in steps that may hang. The run waits only for work that may complete something with an undo.
- **When:** when the run fails: an error of a step, a timeout, an abort of the run (the undos still run, with their own signal). A suspended run is not a failure and compensates nothing; a run that succeeds neither.
- **Errors:** the run still rejects with the **original error** (the same object). An undo that fails does not stop the others; the failures go to `failureOf(error).compensation` as `{ path, error }[]` (empty when every undo succeeded; absent when nothing was undone), and `start()` gives them as `outcome.compensation`.
- **Events:** `node:undo` (`path`, `status` `"ok"` or `"error"`, `duration`) before `run:end`; the trail gets an entry `"undone"`, the monitor marks the node `"undone"`, `renderTree` prints `↶ undone`, `toMermaid` has an `undone` class and `@esteira/otel` opens an `undo <path>` span.
- **`compensate: false`** (`run(input, { compensate: false })`, also for `resume`) turns it off.
- **`pipe.cancel(snapshot, options?)`** compensates from a snapshot without running any step: a run suspended at a wait nobody will answer, or one that failed with `compensate: false`. It undoes the nodes the snapshot holds as completed, in reverse order of its trail, with their outputs decoded by their codec, and gives `{ compensated: string[], failed: { path, error }[] }` (a promise in an async pipe, the value in `pipe.sync`); `options.observers` get `node:undo`. The state an undo sees is rebuilt from the snapshot (the outputs of its level; `input` only at the top level). Observers see the cancel as a run of the snapshot's `runId`: `run:start` (`resumed: true`), the `node:undo` events, and `run:end` `"ok"` (or `"error"` with the first failed undo), so the monitor shows it.
- **Snapshot of a compensated run:** after compensating, a failed run takes its snapshot once more, with the `"undone"` entries in its trail; `onSnapshot` gets it as the last one and `failureOf(error).snapshot` is it. A node whose last entry is `"undone"` is not completed: `cancel` skips it (cancelling the snapshot of a run that compensated itself undoes nothing, except the undos that failed), and `resume` runs it again, with everything inside it and the nodes around it (their other nodes stay restored). If `onSnapshot` throws on that last snapshot, the error is dropped and the previous snapshot stays in `failureOf(error).snapshot`.

```ts
const outcome = await booking.start(trip);
if (outcome.status === "suspended" && expired(outcome.waits)) {
	const { compensated, failed } = await booking.cancel(outcome.snapshot);
}
```

- **Resume:** a resumed run that fails compensates the nodes it restored from the snapshot too, in the order they completed before.
- **JSON:** `"undo": { "use": "refund" }` on a `use`, `pipe`, `value` or `when` node (on a `when` it goes on its `run`, like the rest of its policy), also inside the `run` of a map. The registered function gets `(output, ctx)`, as any registered function gets `(value, ctx)`; it does not get the state. `toJSON()` writes it back; an undo written as a TypeScript function makes the node opaque (reason `"undo"`).
- **Limits:** a strategy restored by an earlier resume does not say which case it chose, so `cancel` of a later snapshot skips the undo of that case itself (the undos inside the case still run). A step whose own function completes after its `timeout` is not undone (it ended `"timeout"`, so it never completed); the nodes inside it are. Late completions are undone only when the run fails: a timed-out attempt that completes after a successful retry is not.
