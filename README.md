# Esteira

Typed pipes of named steps, where you know everything that happens inside: which steps exist, which ran, where a run is, which branch it took, what each step received and returned, and where to resume.

> **Status:** private. Not published to npm. Version 0.1 (sections marked 0.2 and 0.3 describe features that land in those versions).

## Why

A pipe is a list of named steps. Each step's name is its key in the accumulated state, its path in the events and its node in the monitor. Every function receives the typed state of all the steps before it. Because the structure is data, you can ask a pipe, at any time:

- which steps exist (`pipe.describe()`, `renderTree`);
- which already ran, which one is running now and which case a strategy chose (`monitor()`);
- what each step received and returned (events with `capture`, redacted);
- where a run failed (`failureOf(error)`), and, from 0.2, where to resume it.

## Install

Esteira is private: depend on it by local path.

```json
{ "dependencies": { "esteira": "file:../esteira" } }
```

(or `bun link`). Run `bun run build` in the Esteira repository first, so `dist/` exists.

- Zero runtime dependencies, ESM only.
- Runs on Bun, Node >= 22 and in the browser (no `node:` imports).
- Four entry points: `esteira` (`pipe`, `codec`, `failureOf`, `EsteiraError`), `esteira/observe` (`monitor`, `renderTree`, `toMermaid`), `esteira/spec` (`validateSpec`, `parseExpr`) and `esteira/testing`.

## Quick start

```ts
import { pipe } from "esteira";
import { monitor, renderTree } from "esteira/observe";

const enrich = pipe<User, Profile, { user: User }>("enrich")(
	// 3rd generic: state required from the parent
	{ raw: (s, ctx) => fetchProfile(s.input.id, ctx.parent.user.tenant) },
	{ profile: (s) => normalize(s.raw) },
);

const pay = pipe<Orders, Payment>("pay")(
	{ auth: (s) => authorize(s.input) },
	{ capture: (s) => capturePayment(s.input, s.auth) },
);

const checkout = pipe<Input, Receipt>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{
		parallel: {
			profile: { pipe: enrich, from: (s) => s.user },
			orders: fetchOrders,
		},
		concurrency: 2,
	},
	{ review: { when: (s) => s.profile.score < 50, run: awaitReview } }, // Review | undefined
	{
		payment: {
			strategy: (s) => s.orders.method,
			cases: {
				// exhaustive over the key type
				pix: payPix,
				card: {
					run: { pipe: pay, from: (s) => s.orders },
					retry: { times: 3, delay: 200 },
					timeout: 2_000,
				},
			},
		},
	},
	{ receipt: (s) => build(s.user, s.payment) },
);

const live = monitor();
const receipt = await checkout.run(input, {
	observers: [live],
	runId: "run-1",
});

console.log(renderTree(checkout.describe(), live.get("run-1")));
```

A run that failed at the card prints:

```
checkout  ✗ error 1.2s CardDeclined: insufficient funds
├─ user  ✓ ok 12ms
├─ parallel  concurrency=2  ✓ ok 230ms
│  ├─ profile [pipe]  ✓ ok 230ms
│  │  ├─ raw  ✓ ok 180ms
│  │  └─ profile  ✓ ok 50ms
│  └─ orders  ✓ ok 95ms
├─ review [when]  – skipped
├─ payment [strategy]  ✗ error 910ms → card CardDeclined: insufficient funds
│  ├─ pix  – skipped
│  └─ card [pipe]  retry=3 timeout=2000ms  ✗ error 905ms attempts=4 CardDeclined: insufficient funds
│     ├─ auth  ✓ ok 100ms
│     └─ capture  ✗ error 200ms CardDeclined: insufficient funds
└─ receipt  · pending
```

`examples/checkout.ts` runs this pipe with the tree redrawn live: `bun examples/checkout.ts [ok | error | resume | all]` (`--plain` prints only the final trees, `--fast` removes the artificial delays). The `resume` scenario fails at the card capture, passes the last snapshot through `JSON.stringify`/`JSON.parse`, resumes from it, and prints the resumed tree (completed steps `↺ restored`, not run again) and its `toMermaid` diagram.

## Concepts

- **A step is a record key.** `{ user: fn }` declares the step `user`; its output is `s.user` for every later step.
- **The state `s`** is `{ input }` plus one key per step already completed, fully typed. Reading a step that has not run yet is a type error. `input` is reserved.
- **A stage** is one argument of the declaration: a record with **exactly one key** (a named step), or a parallel stage `{ parallel: { ... }, concurrency? }`. A record with two keys, a repeated key or a malformed node is a type error and throws `EsteiraError` with code `"declaration"` where the pipe is declared.
- **The output** of a pipe is the output of its last stage (for a parallel stage, the record of its branches), checked against `Output`.
- **Paths** name every node, at every level, and do not change when you insert a step:
  - a top-level step: `user`; the root is `""`;
  - a parallel branch: its own key (`profile`); the group itself: `(profile+orders)` (it does not enter the state);
  - inside a nested pipe: `profile/raw`;
  - a strategy case: `payment:card`, and inside it `payment:card/auth`; `otherwise` is `payment:otherwise`;
  - the target of a `when` shares the path of its step.
- **Names** cannot be empty, contain `/ : + ( )`, start with `$` or `~`, or be `__proto__`, `constructor` or `prototype`. `input` and `parallel` are reserved step names.
- **At most 12 stages per pipe** (the typed overloads stop there). For more, nest pipes: a parallel stage and a strategy count as one stage each.

## Building pipes

Nodes are **object literals**. There are no helper functions such as `step()` or `when()`: helpers called as functions break the inference of `s` in the stages after them.

| Node           | Form                                                                         | Output in the state           |
| -------------- | ---------------------------------------------------------------------------- | ----------------------------- |
| Function       | `(s, ctx) => value` (sync or async)                                          | the awaited value             |
| Policy         | `{ run, retry?, timeout?, capture?, encode?, decode?, codec?, snapshot? }`   | the output of `run`           |
| Nested pipe    | `{ pipe, from? }`, or a pipe directly when its entry accepts the whole state | the pipe output               |
| Conditional    | `{ when, run, ...policy }`                                                   | `T \| undefined`              |
| Strategy       | `{ strategy, cases, otherwise? }`                                            | the union of the case outputs |
| Map            | `{ map, run, concurrency?, settle?, retry?, timeout?, capture? }`            | the list of results (`R[]`)   |
| Parallel stage | `{ parallel: { a, b }, concurrency?, settle? }`                              | one key per branch            |

`run` is a function or a mounted pipe (`{ pipe, from }`). A node is recognized by the keys `run`, `when`, `strategy`, `pipe` or `map` (in a conditional and in a map, `run` is the target).

### Parallel

```ts
{ parallel: { profile: { pipe: enrich, from: (s) => s.user }, orders: fetchOrders }, concurrency: 2 }
```

Each branch is a named step and enters the state; branches receive the state from before the stage. `concurrency` limits how many branches run at the same time (the others wait, in declaration order); without it all start together. A failing branch cancels the running siblings (their `ctx.signal` aborts, they end `aborted`), prevents the ones not started, and the stage rejects with that branch's original error.

### Parallel with settle

```ts
{ parallel: { fastpost: quoteFast, cargo: quoteCargo }, concurrency: 2, settle: true }
// s.fastpost: { ok: true; value: Quote } | { ok: false; error: unknown }
```

With `settle: true` every branch runs to its end and enters the state as `{ ok: true, value }` or `{ ok: false, error }` (the original error): a failure no longer cancels the siblings, and the group ends `ok`. The failed branch still ends `error` in the events, the trail and the monitor. An abort of the run, or an error from `onSnapshot`, still fails the run. `concurrency` works as without settle, and a sync pipe runs the branches one after the other.

Snapshots store each outcome: `{ ok: true, value }` (the value through the branch codec, if any) or `{ ok: false, error: { name, message } }`. `resume` restores a failed branch as that stored form, without running it again; `resume(snapshot, { rerun: ["cargo"] })` runs the paths given again (with everything below them). `settle` is part of the snapshot `version`. In JSON it is `"settle": true` on the parallel stage.

### Strategy

```ts
{ payment: { strategy: (s) => s.orders.method, cases: { pix: payPix, card: payCard } } }
```

The selector returns a key; `cases` must cover the whole union of its type. When the type is an open `string`, `otherwise` is required. A key with no case and no `otherwise` throws `EsteiraError` with code `"unmatched-case"`. Each case accepts anything a step accepts, including a pipe. The chosen case appears in the `node:choice` event and in the monitor; the other cases end `skipped`. `describe()` lists every case.

### When

```ts
{ review: { when: (s) => s.profile.score < 50, run: awaitReview } }
{ notify: { when: (s) => s.review?.by === "bot", run: sendMail, retry: { times: 2 }, timeout: 5_000 } }
```

A conditional is a `{ run, ...policy }` with a predicate: `run` is a function or a mounted pipe, and the policy keys (`retry`, `timeout`, `capture`, `encode`, `decode`, `codec`, `snapshot`) apply to it. `s` and `ctx` are inferred in `when` and in `run`. When the predicate is false the step ends `skipped` and its value is `undefined`, so the output in the state is `T | undefined`.

> **Deprecated:** `{ when, then }` (with `{ when, then: { run, ...policy } }` for a policy) is still accepted and compiles to the same tree, with the same paths, events and snapshot `version`, so snapshots taken before keep resuming. It has a `then` key, so it is a **thenable**: `await`, `Promise.resolve` or returning it from an `async` function calls `then` as if it were a promise. Write `{ when, run }` instead; `run` and `then` together are an error.

### Map

```ts
{ charges: { map: (s) => s.orders, run: (s: { input: Order }) => charge(s.input), concurrency: 4 } }
{ invoices: { map: (s) => s.customers, run: invoicePipe, settle: true } } // invoicePipe: pipe<Customer, Invoice>
```

`map` gives a list from the state (`s` is inferred), and `run` runs once per item; the step adds the list of results, `R[]` (`{ ok, value } | { ok: false, error }` per item with `settle: true`). Items run in order, one at a time; `concurrency` lets more run at once (async only: a sync pipe runs them one after the other and refuses `concurrency`).

Each item runs in a level of its own, at path `charges/~0`, `charges/~1`, ... (names never start with `~`): its state is `{ input: item }`, `ctx.index` is the index of the item, and `ctx.parent` is the state around the map. A pipe given as `run` gets the item as entry and its steps run at `charges/~0/step`. `run` may also be `{ run, ...policy }`, whose `retry` and `timeout` apply to each item; the `retry`, `timeout` and `capture` of the map itself apply to the whole map (a retry calls `map` again and runs every item again).

> **Annotate the item in an inline `run`:** `run: (s: { input: Order }) => ...`. The item type cannot be inferred from `map` in the same object literal (the same limit as `encode`/`decode`); a pipe, a declared function or an annotated lambda is checked against the item, so a mismatch is a type error. Annotate `ctx` too when the pipe declares a `Parent` and you read `ctx.parent` (`ctx: Context<State>`).

Without `settle`, the first failing item cancels the running ones (they end `aborted`), skips the queued ones and fails the map with the original error; `failureOf(error).path` is the path inside the item (`charges/~2` or `charges/~2/step`). Events: `node:start`/`node:end` for the map (kind `"map"`) and for each item (with the kind of `run` and the item path), and `node:items` with the length of the list. `describe()` shows the map with one child, the template `~` (the structure of `run`), and the snapshot `version` includes it. `renderTree` with a run prints `done/total` on the map line and lists only the items that did not end well; the monitor keeps the items as children of the map, with `items` (the length of the list).

Snapshots keep one record per finished item (`state["charges/~3"]`), and `state["charges"]` holds the length of the list while the items run (the list of results once the map ends). On resume `map` is called again: finished items are restored, the others run, and a list of another length is `EsteiraError` `"snapshot-mismatch"` with reason `"items"`. `replace` accepts the template path (`"charges/~/step"` replaces that step in every item) or the path of one item (`"charges/~2/step"`). In JSON a map is `{ "map": "$orders" | Expr, "run": node, "concurrency"?, "settle"?, ...policy }`; inside `run`, `"$input"` is the item and `"$parent"` the state around the map, and a `"pipe"` without `"from"` gets the item.

### Wait

`{ approval: { wait: { data?, validate?, deadline? } } }` suspends the run until a signal for it arrives, typed by what `validate` returns: see [Waiting for a signal (human approval)](#waiting-for-a-signal-human-approval).

### Undo

`{ charge: { run: chargeCard, undo: (c: Charge) => refund(c) } }` compensates a step that completed when the run fails later: see [Compensation (saga)](#compensation-saga).

### Nested pipes and the parent state

`{ pipe: sub, from: (s) => entry }` mounts a pipe inside another; without `from`, a pipe is accepted directly when its entry accepts the whole state. The third generic of `pipe<Entry, Output, Parent>` declares the state the pipe requires from the pipe that mounts it; inside, `ctx.parent` has that type, and mounting it where the parent state does not match is a type error. Running such a pipe alone needs `run(input, { parent })`, which is handy in tests.

To retry a group of steps, put them in a nested pipe and give it a policy: `{ run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3 } }`. Each attempt runs the nested pipe from the start, with a clean state.

### `ctx`

Every function receives `(s, ctx)`, with `ctx = { signal, attempt, path, runId, pipe, parent, trail, index? }`: the abort signal of the node, the attempt number (1 without retry), the node path, the run id, the name of the innermost pipe, the parent state, `trail`, the nodes already ended in this run (`path`, `status`, `duration`, `attempts`, `choice`), and, inside a map item, `index`, the index of the item.

## Errors, retry, timeout, cancellation

- **Errors rise unwrapped:** the run rejects with the original error of the failing step, so `instanceof` keeps working.
- **Failures of the library are one class, `EsteiraError`,** discriminated by `code`; checking the code narrows `details`:

  | `code`                | When                                                     | `details`                                                   |
  | --------------------- | -------------------------------------------------------- | ----------------------------------------------------------- |
  | `"timeout"`           | a step ran out of time                                   | `path`, `timeout`                                           |
  | `"unmatched-case"`    | a strategy got a key with no case and has no `otherwise` | `path`, `key`                                               |
  | `"sync-violation"`    | something async reached a sync pipe                      | `path`, `reason` (`"promise"`, `"timeout"`, `"async-node"`) |
  | `"declaration"`       | a declaration cannot run (thrown where it is declared)   | `code`, `pipe`, `path`                                      |
  | `"invalid-spec"`      | `pipe.fromJSON` got a spec it cannot load                | `issues`, `pipe`                                            |
  | `"snapshot-mismatch"` | `resume` got a snapshot this pipe cannot resume          | `reason`, `expected?`, `actual?`, `path?`                   |

  ```ts
  import { EsteiraError } from "esteira";

  try {
  	await checkout.run(input);
  } catch (e) {
  	if (e instanceof EsteiraError && e.code === "timeout") console.log(e.details.path, e.details.timeout);
  }
  ```
- **`failureOf(error)`** tells where it happened: `{ pipe, path, attempt, phase }`, with `phase` one of `step`, `select` (a `from` threw), `choice` (a selector or predicate threw), `snapshot` (0.2) or `abort`; after a compensation, `compensation` lists the undos that failed (see [Compensation (saga)](#compensation-saga)).
- **Retry:** `retry: { times, delay?, when? }`. `times` counts the extra attempts (the total is `times + 1`); `delay` is a number of ms or `(attempt) => ms`; `when(error)` decides whether to try again. An aborted run is never retried. Each failed attempt emits `node:retry`.
- **Timeout:** `timeout: ms` aborts the node's `ctx.signal` and rejects with `EsteiraError` code `"timeout"` (the node ends `timeout`). The node does not wait for the aborted function, so with a retry the next attempt may overlap a function that ignores its signal. `timeout: { ms, settle: true }` prevents that: the attempt still fails with `"timeout"` at once, but the retry starts only after the aborted function settles (resolves or rejects); an abort of the run stops the wait. Without a retry, `run` rejects at once, as with `timeout: ms`. JSON accepts the same object (`"timeout": { "ms": 2000, "settle": true }`).
- **Cancellation:** `run(input, { signal })` stops the run between nodes and reaches every function as `ctx.signal`.
- **Clock:** every `now`, retry delay and timeout goes through `options.clock` (the system clock by default; any object with `now()` and `sleep(ms, signal?)`), so tests can use a manual clock.

## Concurrency is I/O concurrency

Esteira runs in a single thread. A parallel stage overlaps **waiting** (network, disk, timers): while one branch awaits, another runs. It does not run JavaScript on several cores: a branch doing heavy CPU work blocks every other branch until it yields. CPU parallelism with workers is out of scope.

## Sync mode

```ts
const totals = pipe.sync<Cart, Totals>("totals")(
	{ subtotal: (s) => sum(s.input.items) },
	{ tax: (s) => s.subtotal * 0.1 },
	{ total: (s) => ({ total: s.subtotal + s.tax }) },
);
const result = totals.run(cart); // Totals, not a Promise
```

Same declaration, same `describe()`, same events and monitor; `run` returns the output directly. A step that returns a `Promise` is a type error (and an `EsteiraError` `"sync-violation"` at run time). A sync pipe can be mounted in an async one, not the other way round. What sync mode does **not** have:

- `timeout` (type error and `EsteiraError` `"declaration"`);
- waiting between attempts: retries are immediate and `delay` is not accepted;
- real parallelism: the branches of a parallel stage run in declaration order, and `concurrency` is not accepted;
- cancellation in the middle of a step: the `signal` is checked only between nodes;
- an async `onSnapshot` (0.2): it must be synchronous.

As in async mode, the first error ends the run.

## Observing a run

Pass observers in `run(input, { observers })`. An observer is a function that receives each event:

| Event                     | When                                                                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run:start` / `run:end`   | start and end of the run; `run:end` has the final status (`ok`, `error`, `aborted`, `suspended`); `run:start` says whether it is a resumed run and carries `description` (the pipe's `describe()`) |
| `node:start` / `node:end` | per node; `node:start` at each attempt, one `node:end` with status `ok`, `error`, `aborted`, `timeout`, `skipped`, `restored` or `suspended`, the attempt and the duration                         |
| `node:undo`               | a failed run (or `pipe.cancel`) ran the undo of a completed node: `status` `ok` (the node is now `undone`) or `error`, and the duration                                                            |
| `node:retry`              | an attempt failed and another one will start                                                                                                                                                       |
| `node:choice`             | a strategy chose a case                                                                                                                                                                            |
| `node:items`              | a map has its list: `count` items will run (or be restored) at `path/~0` ... `path/~(count-1)`                                                                                                     |

**Values are off by default:** no event carries an input or an output. Turn capture on per run:

```ts
await checkout.run(input, {
	observers: [live],
	capture: { redact: (value, { path, side }) => mask(value) }, // or capture: true
});
```

Then `node:start` carries `input` (a shallow copy of the state the node received) and `node:end` carries `output`, after `redact`. A redact that throws drops the value. A step can override the run: `{ run: fn, capture: false }` hides its values, and `{ run: fn, capture: (value, info) => ... }` replaces the run's redact. Both also apply to the step's descendants (a nested pipe, the cases of a strategy). An observer that throws, or returns a rejected promise, never breaks the run nor the other observers.

### `monitor()`

`monitor()` (from `esteira/observe`) is an observer that keeps the state of the last runs in memory:

```ts
const live = monitor({ limit: 100 }); // keeps the last 100 runs (default)
await checkout.run(input, { observers: [live], runId: "run-1" });

live.runs(); // summaries, oldest first
live.get("run-1"); // the tree: status, chosen case, attempts, duration, captured values, error of each node
live.current("run-1"); // the deepest running paths, e.g. ["profile/raw", "orders"]; [] once finished
live.get("run-1")?.failedAt; // the path where it failed
const stop = live.subscribe((event) => redraw(event.runId));
```

When the limit is reached, the oldest finished run is evicted first. Captured values are kept **by reference** and stay in memory as long as the run is kept: redact what you do not want to hold.

### Hooks for a host: `around`, `retry: false`

```ts
await checkout.run(input, {
	// wraps every attempt of every node: groups, nested pipes, strategies and whens included
	around: (node, next) => withTransaction(node.path, next),
	retry: false, // no node retries in this run (its timeouts still apply)
});
```

`around(node, next)` receives `{ path, name, kind, pipe, runId, attempt }` (never a value) and `next()`, which runs the node and returns what it returns (a value or a promise). It runs after `node:start` of each attempt. An error thrown by the hook is the error of the node; one that comes out of `next()` passes unchanged. In a sync pipe the hook must be synchronous (a promise is an `EsteiraError` `"sync-violation"`). The `ctx` handed to a function is frozen. `esteira-otel` uses `around` to make the span of the node the active one.

### `renderTree` and `toMermaid`

`renderTree` and `toMermaid` come from `esteira/observe`. `renderTree(pipe.describe(), run?)` returns the tree as text (see the quick start); with a `RunView` from the monitor it shows status, chosen case, attempts and duration of each node. Without a run:

```
checkout
├─ user
├─ parallel  concurrency=2
│  ├─ profile [pipe]
│  │  ├─ raw
│  │  └─ profile
│  └─ orders
├─ review [when]
├─ payment [strategy]
│  ├─ pix
│  └─ card [pipe]  retry=3 timeout=2000ms
│     ├─ auth
│     └─ capture
└─ receipt
```

`toMermaid(pipe.describe(), run?)` (0.2) returns a Mermaid flowchart, with a class per status when a run is given:

```
flowchart TD
  n0(["checkout"])
  n1["user"]
  subgraph s1 ["profile"]
    n2["raw"]
    n3["profile"]
  end
  n4["orders"]
  n5{"review?"}
  n6["review"]
  n7{"payment"}
  ...
```

Both are pure functions with no dependencies. `pipe.describe()` is the static tree (name, kind, path, mode, cases and policy of every node) and never runs anything.

## Snapshots and resume (0.2)

A snapshot is plain data: `{ format, pipe, version, runId, input, at, state, trail }` (plus `suspended` when the run stopped at a wait). `format` is `"esteira-snapshot/2"` since 0.5; snapshots without it (taken before) still resume. `state` holds the output of every completed node by path, at every level; `at` is the top-level stage to resume from (`null` when the run finished).

> **Warning:** snapshots store step outputs in clear text, even when `capture` is off. `capture` only governs events. Use `encode` to mask or drop sensitive fields, or `snapshot: false` to keep a step out of the snapshot.

```ts
let last: Snapshot<typeof checkout> | undefined;
try {
	await checkout.run(input, {
		runId: "run-1",
		onSnapshot: (snapshot) => {
			last = snapshot;
		},
	});
} catch (error) {
	save(JSON.stringify(last)); // plain data: store it anywhere
}
// later, after a crash or a failure
const snapshot = JSON.parse(load("run-1")) as Snapshot<typeof checkout>;
await checkout.resume(snapshot); // same runId; completed steps are restored, not run again
```

`Snapshot<P>` is discriminated by `at`: after `if (snapshot.at === "payment")`, `snapshot.state` has the encoded type of every step before `payment`.

- **Codec:** `{ run, encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) }`, or `{ run, codec: codec(encode, decode) }` (`codec` is exported by `esteira`), turns an output into plain data and back (`Date`, `Map` and class instances do not survive `JSON.stringify`); `encode` can also mask fields. `encode` and `decode` need annotated types: it is the only place without inference.
- **`snapshot: false`** leaves a step out of the snapshot; such a step runs again on resume.
- **`onSnapshot`** is called after each completed step and awaited before the next one. The guarantee is **at least once**: if the process dies after a step's side effect and before its snapshot is stored, that step runs again on resume. Steps with side effects must be idempotent; `ctx.runId` and `ctx.path` are the same on resume, so `${ctx.runId}:${ctx.path}` is a ready idempotency key.
- **If `onSnapshot` throws**, the run stops with that error, unwrapped (`failureOf(error).phase === "snapshot"`). When a step fails, `failureOf(error).snapshot` is the last snapshot (only when `onSnapshot` was given).
- **`pipe.resume(snapshot, options)`** skips completed nodes (they end with status `restored`), keeps the case a strategy had chosen, keeps completed parallel branches, and runs the rest. `run:start` has `resumed: true` and the run id of the snapshot. `resume(snapshot, { rerun: [path] })` runs the given paths again (and everything below them) although the snapshot holds them; an unknown path is a `TypeError`.
- **Snapshot mismatch:** `version` is a hash of the structure of `describe()` (names, kinds, paths, modes and cases; policies such as `retry`, `timeout` and `concurrency` do not count) plus a mark for each codec, each `snapshot: false` and each `settle`. `resume` throws `EsteiraError` with code `"snapshot-mismatch"` when the snapshot does not fit the pipe: its `details.reason` is `"shape"` (not a snapshot), `"pipe"` (another pipe), `"version"` (the structure changed), `"path"` (an unknown path), `"items"` (the list of a map it stopped in has another length now) or `"signal"` (a signal for a path or token that is not waiting in it). Changing the body of a function without changing the structure is **not** detected.
- **Manual version:** `pipe(name, { version: "2026-11" })` (or `pipe.sync(name, { version })`, or `"version"` at the root of a JSON spec) stores that string as the snapshot `version` in place of the hash, and `resume` compares with it. Snapshots then resume across any change of the steps (bodies, order, new steps), and a different version throws `"snapshot-mismatch"` with reason `"version"`: change it when old snapshots must stop resuming. `toJSON()` writes it back. Without it, nothing changes.
- Storing snapshots (file, database) is up to you.

## Waiting for a signal (human approval)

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
- **`pipe.resume(snapshot, { signals })`** answers waits by path or by token: `{ signals: { approval: payload } }` or `{ signals: { [token]: payload } }`. The payload goes through `validate` (without it the payload is the output, typed `unknown`); an error of `validate` is the error of the wait (`failureOf(error).path` is its path). A wait still without a signal suspends again with the same token, data and deadline; a signal for a path or token that is not waiting is `EsteiraError` `"snapshot-mismatch"` with reason `"signal"`.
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

## Compensation (saga)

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
- **Events:** `node:undo` (`path`, `status` `"ok"` or `"error"`, `duration`) before `run:end`; the trail gets an entry `"undone"`, the monitor marks the node `"undone"`, `renderTree` prints `↶ undone`, `toMermaid` has an `undone` class and `esteira-otel` opens an `undo <path>` span.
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

## Durable runs (ports)

`esteira/durable` keeps runs across processes. The library implements no database, queue or timer: you give the engine your own implementations of a few small interfaces (ports), and it runs pipes over them. Everything that crosses a port is JSON data, and every method is async.

```ts
import { createEngine } from "esteira/durable";

const engine = createEngine({ pipes: { refunds }, store, events, scheduler }); // events, scheduler, clock, capture: optional
const run = await engine.start("refunds", { orderId: "o1" }, { idempotencyKey: "order-o1" });
if (run.status === "suspended") {
	// later, from a webhook or a UI: by token, or by { runId, path }
	await engine.signal({ token: run.waits[0].token }, { approved: true, by: "ana" });
}
```

- **Ports:** `RunStore` (`create`, `get`, `update(record, expectedRevision)`, `findWait(token)`, `list({ pipe?, status?, cursor?, limit? })`), `EventStore` (`append`, `read(runId, after?)`), `Scheduler` (`schedule({ at, runId, reason })`, `cancel(id)`), `Trigger` (`engine.connect(trigger)`) and `Transport` (`request(command)`, `subscribe(filter, onEvent)`), whose server side is `engine.handle(command)` and `engine.subscribe`. A `RunRecord` is `{ runId, pipe, version, status, input, idempotencyKey?, snapshot?, waits, error?, output?, revision, createdAt, updatedAt }`, with `status` `"running" | "ok" | "error" | "suspended" | "cancelled"`.
- **Compare-and-set is the lease:** every command reads the run, claims it with `update(record, expectedRevision)` and writes a checkpoint the same way after each step (`onSnapshot`). Two engines may share a store: the one whose write loses stops without running anything more and without writing, and a command that loses its claim rejects with `EsteiraError` `"conflict"` (`details.reason`: `"missing"`, `"revision"` or `"status"`).
- **At least once per step:** a step whose effect happened before its checkpoint was written runs again when the run is retried. `ctx.runId` and `ctx.path` do not change across retries, so `${ctx.runId}:${ctx.path}` is the idempotency key to hand to the system the step calls.
- **Failures are kept, not compensated:** runs execute with `compensate: false`, so a failed run stays `"error"` with its last snapshot. `engine.retry(runId)` resumes it (also a `"running"` run whose worker died); `engine.cancel(runId)` compensates a suspended or failed run (`pipe.cancel`) and marks it `"cancelled"`.
- **Deadlines:** a wait with `deadline` becomes a `Scheduler` job (`reason: "deadline"`); when it is due, the host calls `engine.fire(job)`, which cancels the run if it still waits there. A job that no longer applies does nothing, so a scheduler may deliver twice. `"retry"` and `"resume"` jobs are for hosts (a later retry, a watchdog).
- **Events:** each turn appends its events to the `EventStore` after each successful write (errors as `{ name, code?, message }`, without the description of `run:start`); `engine.history(runId, after?)` reads them. Inputs and outputs are recorded only with `createEngine({ capture })`, after its `redact`, exactly as an observer would see them.
- A sync pipe runs too; it cannot await a store, so its run is written once, at the end.

## JSON definitions (0.3)

`pipe.fromJSON(spec, registry)` builds a pipe from a JSON spec whose nodes reference functions registered by name. The selector of a strategy and the predicate of a `when` are a path into the state (`"$orders.method"`) or a safe expression written as a JSON tree (no `eval`, no dependencies); see below.

```json
{
	"name": "checkout",
	"mode": "async",
	"stages": [
		{ "user": { "use": "findUser", "from": "$input.userId" } },
		{
			"parallel": {
				"profile": { "pipe": "enrich", "from": "$user" },
				"orders": { "use": "fetchOrders" }
			},
			"concurrency": 2
		},
		{
			"review": { "when": "$profile.flagged", "run": { "use": "awaitReview" } }
		},
		{
			"payment": {
				"strategy": "$orders.method",
				"cases": {
					"pix": { "use": "payPix" },
					"card": {
						"pipe": "pay",
						"from": "$orders",
						"retry": { "times": 3, "delay": 200 },
						"timeout": 2000
					}
				}
			}
		}
	]
}
```

- The registry is `{ functions?, pipes?, codecs?, retryWhen? }`, each a record by name. A `use` node without `from` gets `(state, ctx)`; with `from` (a path or a template with `$paths` and `{ "$literal": x }`) it gets the resolved value.
- **Expressions** (`when` and `strategy`): a string that starts with `$` is a path, a number, boolean, `null` or any other string stands for itself, `{ "$literal": v }` is a value as it is, and the operators are `eq ne lt lte gt gte` (`[left, right]`), `in` (`[item, arrayOrObject]`), `and` `or` (a list), `not` and `exists` (a path). A missing path is `undefined`; `eq` is strict deep equality; the order operators only compare two numbers or two strings (else `false`); an expression never throws. At most 32 levels and 1000 nodes; a bad one is an `invalid_expr` issue with a pointer. `toJSON()` writes the tree as it was read. For people, `parseExpr(text)` from `esteira/spec` turns `"$total > 100 && $user.vip"` into `{ "and": [{ "gt": ["$total", 100] }, "$user.vip"] }` (`|| && == != < <= > >= in !`, parentheses, numbers, quoted strings, `true`, `false`, `null`); a syntax error throws `EsteiraError` `"invalid-spec"` with an `invalid_expr` issue that names the position.
- A `when` node is `{ "when": "$path", "run": node }` (or `{ "when": { "gt": ["$total", 100] }, "run": node }`); the policy goes on the inner node. The deprecated `"then"` is still read, and `toJSON()` writes it back as `"then"` for a spec read that way (so it round-trips); every other `when` is written with `"run"`.
- The spec is validated when loaded: unregistered names, paths to steps that do not exist at that point, and repeated keys throw `EsteiraError` with code `"invalid-spec"`, whose `details.issues` lists every problem found. To list the issues without building the pipe, use `validateSpec(spec, registry)` from `esteira/spec`, which returns them (`[]` when the spec is valid).
- `pipe.toJSON()` returns the spec when every node is a registered reference; a node that is not (an inline function, say) comes out as an opaque node, `{ "opaque": "step", "path": "a", "reason": "function" }`, which `fromJSON` rejects.
- A pipe built from JSON has **no static types**: its state, entry and output are `unknown`. It has no 12-stage limit.
- Pass the parsed object, not the JSON text.

## Testing

`esteira/testing` returns plain data and has no matchers of its own, so it works with bun:test, vitest and jest.

```ts
import { deferred, manualClock, recordEvents, walker } from "esteira/testing";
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

**Durable references and contract suites.** For tests and development of `esteira/durable` (never production: nothing survives the process), `memoryStore()` (RunStore), `memoryEvents()` (EventStore) and `manualScheduler()` (Scheduler, with `due(now)` and `fireDue(engine, now)`, which can deliver a job twice) implement the ports. `runStoreContract(make, api?)` and `schedulerContract(make, api?)` register the cases a real store or scheduler must pass (create, idempotency key, compare-and-set under two concurrent updates, findWait, pagination, defensive copies); `api` is `{ describe, test, expect }` of your runner, or omitted to use its globals (vitest with globals, jest).

```ts
import { describe, expect, test } from "bun:test";
import { runStoreContract } from "esteira/testing";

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

## API

Each entry exports only what a user needs to name; everything else is an option or a method of what it exports. The hover of every export, of every `RunOptions` option and of every key of a node (`retry`, `timeout`, `capture`, `codec`, `when`, `strategy`, `parallel`, ...) documents it.

| Entry             | Values                                                                                                                                                    | Types                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `esteira`         | `pipe` (with `pipe.sync` and `pipe.fromJSON`; a pipe has `run`, `start`, `runFrom`, `resume`, `cancel`, `describe`, `toJSON`), `codec`, `failureOf`, `EsteiraError` | `Pipe`, `StateOf`, `StateAt`, `StepsOf`, `PathsOf`, `Snapshot`, `RunOptions`, `RunOutcome`, `Context`, `PipeEvent`, `Observer`, `FailureInfo` |
| `esteira/observe` | `monitor`, `renderTree`, `toMermaid`                                                                                                                      | `RunView`, `MonitorNode`, `Description`                                                                                                       |
| `esteira/spec`    | `validateSpec`, `parseExpr`                                                                                                                               | `PipeSpec`, `Registry`, `SpecIssue`, `Expr`                                                                                                   |
| `esteira/durable` | `createEngine`                                                                                                                                            | `RunStore`, `EventStore`, `Scheduler`, `Transport`, `RunRecord`                                                                              |
| `esteira/testing` | `walker`, `manualClock`, `deferred`, `recordEvents`                                                                                                       | `Walker`, `WalkState`, `WalkStep`, `WalkPause`, `ManualClock`, `Deferred`, `EventRecorder`                                                    |

Types that are not exported by name can still be reached from the ones that are, for example `RunOptions<P>["clock"]` for the clock interface or `EsteiraError<"declaration">["details"]`, and `EsteiraError["code"]` for the union of the error codes.

### Types

- `StateOf<P>`: the full state after the last stage.
- `StateAt<P, "payment">`: the state a top-level step receives.
- `StepsOf<P>`: the union of the top-level step names.
- `PathsOf<P>`: the union of the paths, nested ones included.
- `Snapshot<P>` (0.2): a union discriminated by `at`, with values in their encoded form.
- `RunOutcome<P>` (0.5): what `start()` gives, discriminated by `status`.

Pipes declare at most 12 stages; nest pipes for more.

## Out of scope / roadmap

Since 0.5: iteration over a collection (`map`), a parallel stage that keeps partial results (`settle`), suspension until a signal (`wait`, `pipe.start`) and compensation (`undo`, `pipe.cancel`). Since 0.6: ports for durable runs and an engine over them (`esteira/durable`).

Not in this version: going back to an earlier step, storage adapters (SQLite, Postgres: the ports are the extension point; in-memory references for tests are planned for 0.6), a mode that collects errors, CPU parallelism with workers, schema validation at the edges, a web dashboard, and publishing to npm.

Later: in-memory references of the ports and an HTTP transport (0.6), then a dashboard and a block editor as separate packages (0.7). `esteira-otel` (packages/otel), an OpenTelemetry observer with one span per node that never exports values, is already there.

## License

MIT
