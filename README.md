# Esteira

[![npm](https://img.shields.io/npm/v/@esteira/core?color=E5382B&label=%40esteira%2Fcore)](https://www.npmjs.com/package/@esteira/core)
[![CI](https://github.com/oyasm/esteira/actions/workflows/ci.yml/badge.svg)](https://github.com/oyasm/esteira/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@esteira/core)](LICENSE)
[![bundle](https://img.shields.io/bundlephobia/minzip/@esteira/core?label=min%2Bgzip)](https://bundlephobia.com/package/@esteira/core)

Typed pipes of named steps, where you know everything that happens inside: which steps exist, which ran, where a run is, which branch it took, what each step received and returned, and where to resume.

> **Status:** 1.x, stable. `@esteira/core`, `@esteira/cli`, `@esteira/otel`, `@esteira/http` and `@esteira/codegen` follow semver (see [Stability](#stability)); the dashboard, the editor, the ui-model and the MCP server are experimental, in 0.x. Every change is in the [CHANGELOG](CHANGELOG.md).

## What it is

A pipe is a list of named steps. Each step's name is its key in the accumulated state, its path in the events and its node in the monitor. Every function receives the typed state of all the steps before it. Because the structure is data, you can ask a pipe, at any time:

- which steps exist (`pipe.describe()`, `renderTree`);
- which already ran, which one is running now and which case a strategy chose (`monitor()`);
- what each step received and returned (events with `capture`, redacted);
- where a run failed (`failureOf(error)`) and where to resume it.

On top of that core there are nodes for lists (`map`), partial results (`settle`), waiting for a person or a system (`wait`), compensation (`undo`), flows as JSON (`fromJSON` in `@esteira/core/spec`), runs that survive restarts (`@esteira/core/durable`), and separate packages for traces, HTTP, a dashboard and a block editor. [docs/comparison.md](https://github.com/oyasm/esteira/blob/main/docs/comparison.md) says honestly when another tool is the better choice.

## Install

```sh
npm install @esteira/core    # or: bun add @esteira/core, pnpm add @esteira/core
```

- Zero runtime dependencies, ESM only.
- Runs on Bun, Node >= 22 and in the browser (no `node:` imports).
- Five entry points: `@esteira/core`, `@esteira/core/observe`, `@esteira/core/spec`, `@esteira/core/durable` and `@esteira/core/testing` (see [API](#api)).

The companion packages are installed the same way, each with `@esteira/core` as a peer: `@esteira/cli`, `@esteira/otel`, `@esteira/http`, `@esteira/ui-model`, `@esteira/codegen`, `@esteira/dashboard`, `@esteira/editor` and `@esteira/mcp` (see [Packages](#packages)).

## Quick start

```ts
import { pipe } from "@esteira/core";
import { monitor, renderTree } from "@esteira/core/observe";

type Order = { id: string; amount: number };
declare function chargeCard(order: Order): Promise<{ id: string }>; // your code

const flow = pipe<Order, { chargeId: string }>("orders")(
	{
		validate: (s) => {
			if (s.input.amount <= 0) throw new RangeError("amount must be positive");
			return s.input;
		},
	},
	{ charge: { run: (s) => chargeCard(s.validate), retry: { times: 2, delay: 200 }, timeout: 2_000 } },
	{ receipt: (s) => ({ chargeId: s.charge.id }) }, // s.charge is typed from the step above
);

const live = monitor();
const receipt = await flow.run({ id: "o1", amount: 10 }, { observers: [live], runId: "r1" });
console.log(renderTree(flow.describe(), live.get("r1")));
```

```
orders  ✓ ok 14ms
├─ validate  ✓ ok 1ms
├─ charge  retry=2 timeout=2000ms  ✓ ok 12ms
└─ receipt  ✓ ok 0ms
```

Step by step, with a failure and a resume: [docs/guides/first-flow.md](https://github.com/oyasm/esteira/blob/main/docs/guides/first-flow.md).

### A larger example

```ts
import { pipe } from "@esteira/core";
import { monitor, renderTree } from "@esteira/core/observe";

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
- **The output** of a pipe is the output of its last stage (for a parallel stage, the record of its branches). When `pipe<Entry>(name)` omits `Output` (or writes `unknown`), it is inferred from that stage, and `run`, `start` and `resume` give that type; when you write `Output`, the last stage is checked against it. A link of a chain (`.pipe`) never checks the output, so to fix the contract of an inferred pipe write `satisfies Pipe<Entry, Output>` after it.
- **Paths** name every node, at every level, and do not change when you insert a step:
  - a top-level step: `user`; the root is `""`;
  - a parallel branch: its own key (`profile`); the group itself: `(profile+orders)` (it does not enter the state);
  - inside a nested pipe: `profile/raw`;
  - a strategy case: `payment:card`, and inside it `payment:card/auth`; `otherwise` is `payment:otherwise`;
  - the target of a `when` shares the path of its step.
- **Names** cannot be empty, contain `/ : + ( )`, start with `$` or `~`, or be `__proto__`, `constructor` or `prototype`. `input` and `parallel` are reserved step names.
- **12 stages per call; continue with `.pipe(...)`.** The typed overloads stop at 12 stages, and `.pipe(...stages)` adds 1 to 12 more (a parallel stage and a strategy count as one stage each):

  ```ts
  const intake = pipe<Order>("fulfillment")(
  	/* up to 12 stages */
  	{ order: (s) => load(s.input.id) },
  );
  const fulfillment = intake
  	.pipe({ label: (s) => labelOf(s.order) }, { tracking: (s) => track(s.label) })
  	.pipe({ done: (s) => s.tracking }) satisfies Pipe<Order, string>;
  ```

  The chained pipe is the pipe of all the stages declared in one call (same paths, `describe()`, `toJSON()` and snapshot `version`), and the stages of each link see the state after the last stage before it. The pipe it continues is left as it is. `examples/long-flow.ts` chains 24 stages. Nesting pipes still works, and is the way to retry or reuse a group.

  A chained pipe inherits the name, the manual `version` and the `migrate` table of the pipe it continues. With a pinned version, bump it whenever the chained stages change (the hash would have changed by itself), and know that two different continuations of one versioned pipe share its version, so their snapshots are not told apart: prefer declaring the version once, on the full chain you deploy. A value annotated `Pipe<Entry, Output>` has no `.pipe` in its type (the annotation keeps only the pipe): keep the type the declaration infers to continue it.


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
| Parallel stage | `{ parallel: { a, b }, concurrency?, settle?, needs? }`                      | one key per branch            |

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

### Settle on a node

```ts
{ enrich: { run: fetchExtra, settle: true } }
// s.enrich: { ok: true; value: Extra } | { ok: false; error: unknown }
```

`settle: true` on a `{ run }` node (a function, a pipe or `{ pipe, from }`) or on a `{ when, run }` collects its error instead of failing the run: its outcome enters the state and the next stages decide what to do with it. It works after `retry` (the outcome is the last attempt) and in sync pipes; the node still ends `error` in the events and the trail, and an abort or a suspension still stops the run. Snapshots store the outcome as a branch with settle does, `settle` is part of the snapshot `version`, and a settled node takes no `undo` (a failed one has nothing to compensate). On a map, `settle` keeps its meaning: each item settles. In JSON it is `"settle": true` next to `use`, `pipe` or `when`.

### Parallel with needs

```ts
{
	parallel: {
		build: buildApp,
		lint: runLint,
		test: (s: { input: Repo; build: Build }) => runTests(s.build),
		deploy: (s: { input: Repo; build: Build; test: Tested; lint: Lint }) => deploy(s.build),
	},
	needs: { test: ["build"], deploy: ["build", "test", "lint"] },
	concurrency: 2,
}
```

`needs` makes the group a graph of branches (a DAG): `{ [branch]: names of sibling branches it waits for }`. See `examples/ci.ts` (`bun run example:ci`).

- **Start.** A branch starts only after every branch it needs ended `ok` (or `restored`). Among the ready ones the order is the declaration order, and `concurrency` still limits how many run at once. A branch without `needs` behaves as before.
- **State.** A branch with `needs` receives the state from before the group plus the outputs of all its ancestors, the transitive closure of its `needs` (`deploy` above sees `build`, `test` and `lint`, and `test` sees only `build`). With `settle: true` they come as `{ ok, value }` outcomes.
- **Failure without `settle`.** As in any group: the first failure cancels the running branches (`ctx.signal` aborts), the ones not started end `skipped` (that includes every dependent), and the group rejects with the original error.
- **Failure with `settle`.** The dependents of a branch that failed, direct and transitive, do not run: they end `skipped` (a `node:end` without `node:start`) and enter the state as `{ ok: false, error }`, the error being an `EsteiraError` with code `"dependency"` and `details: { path, needs }`. The other branches go on and the group ends `ok`.
- **Suspension.** A branch held back by a suspended ancestor (a `wait`) emits no event and stays `pending`; the group suspends when the rest ends, and on `resume` the restored branches count as done and free their dependents. A sync pipe runs the branches in a stable topological order, ties broken by declaration order.
- **Rerun.** `resume(snapshot, { rerun: ["test"] })` runs `test` again but does not run again the dependents that had completed: they stay restored. Name them in `rerun` as well to run them again.
- **Version.** The order of the names inside a list of `needs` does not change the snapshot `version`; the set of dependencies does.
- **Declaration.** A name that is not a sibling, a branch that needs itself and a cycle are `EsteiraError` `"declaration"` with code `"invalid-needs"` (also from `fromJSON`).

> **Annotate `s` in a branch with `needs`:** `test: (s: { input: Repo; build: Build }) => ...`. The output of a sibling cannot be inferred inside the same object literal (the same limit as the item of a `map`), so the branch states what it reads and the declaration checks the annotation against the state before the group plus the outputs of its ancestors (as outcomes with `settle`); a mismatch is a type error with a message that starts with "esteira:". Only branches written as functions get the wider state; a branch written as `{ run, retry, ... }` or `{ pipe, from }` with `needs` receives the wider state at runtime, but its type does not know it. To give such a branch a retry, write it as a function that runs a nested pipe, which carries the policies (and pass the signal on):

```ts
const runTests = pipe<Build, Tested>("tests")({
	result: { run: (s, ctx) => tests(s.input, ctx.signal), retry: { times: 2 } },
});

// in the group:
test: (s: { input: Repo; build: Build }, ctx) => runTests.run(s.build, { signal: ctx.signal }),
```

In JSON, `"needs": { "test": ["build"] }` goes on the parallel stage, and inside `test` the ancestors are in scope: `"$build"` resolves to the output of `build` (and `"$build"` in `lint`, which does not need it, is a `validateSpec` issue). `needs` appears in `describe()` (`policy.needs`, only the branches that have dependencies), in `renderTree` (`needs=build,lint` on the branch line), in `toMermaid` (an edge from each ancestor to its dependent) and in the snapshot `version`, in every case only when present: a pipe without `needs` keeps its version, so its stored snapshots keep resuming.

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

> **Removed in 0.8:** `{ when, then }`. A node with a `then` key is a thenable (`await` calls it as if it were a promise), so it is now a type error and an `EsteiraError` `"declaration"`; write `{ when, run }` (`{ when, then: { run, ...policy } }` is `{ when, run, ...policy }`). Both forms compiled to the same tree, so snapshots taken with the old one keep resuming.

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

`{ approval: { wait: { data?, validate?, deadline? } } }` suspends the run until a signal for it arrives, typed by what `validate` returns: see [human approval](https://github.com/oyasm/esteira/blob/main/docs/guides/human-approval.md). `validate` may also be a Standard Schema: the signal is then its output, and a payload it refuses is `EsteiraError` `"invalid-value"`.

### Validating the input and the output

`pipe(name, { input, output })` takes [Standard Schemas](https://standardschema.dev) (zod, valibot, arktype, ...), with no dependency on any of them:

```ts
import { z } from "zod";

const order = pipe("order", { input: z.object({ id: z.string() }) })({
  load: (s) => findOrder(s.input.id), // s.input is { id: string }, inferred from the schema
});
```

- The input goes through `input` before anything runs (in `run`, `start` and `runFrom`; not in `resume`, whose snapshot keeps the input that was validated). The output goes through `output` after the last stage. What a schema gives back takes the place of the value, so a schema that transforms (`z.coerce.number()`) works.
- A value a schema refuses fails with `EsteiraError` `"invalid-value"` (`details: { at, path, issues }`); `failureOf(error).phase` is `"input"` or `"output"`. A refused input fails before `run:start`; a refused output fails the run, which compensates like any failure. A sync pipe refuses an async schema with `"sync-violation"`.
- `.pipe(...)` keeps both schemas: it continues the same pipe.
- In JSON, `"input"` and `"output"` at the root of the spec, and `"wait": { "validate": name }`, name schemas in `registry.schemas`; `toJSON` writes the names back.

### Sleep

```ts
{ cooldown: { sleep: { for: 3 * 86_400_000 } } }
{ reminder: { sleep: { until: (s) => s.order.dueAt } } } // ms of the run clock, or a Date
```

A durable sleep: it always suspends, like a wait, and the waits of the suspension carry the time it wakes up (`until`, ms of the run clock). A `resume` from that time on completes it with no signal, and its output is the time it woke up; a `resume` before suspends again with the same token; a signal for its path wakes it early. Nothing sleeps in the process: with the durable engine and a `Scheduler`, a sleep becomes a `"wake"` job and `engine.fire` resumes the run when it is due. In JSON: `{ "sleep": { "for": ms } }` or `{ "sleep": { "until": path or expression } }`. `bun run example:sleep` runs a trial of seven days with the manual clock and scheduler of `@esteira/core/testing`.

### Undo

`{ charge: { run: chargeCard, undo: (c: Charge) => refund(c) } }` compensates a step that completed when the run fails later: see [compensation (saga)](https://github.com/oyasm/esteira/blob/main/docs/guides/saga.md).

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
  | `"invalid-spec"`      | `fromJSON` got a spec it cannot load                     | `issues`, `pipe`                                            |
  | `"snapshot-mismatch"` | `resume` got a snapshot this pipe cannot resume          | `reason`, `expected?`, `actual?`, `path?`                   |
  | `"unmet"`             | a node with `retry.until` used every attempt and its output never satisfied it | `path`, `attempts`                     |
  | `"invalid-value"`     | a Standard Schema refused the input or the output of a run, or the payload of a signal | `at` (`"input"`, `"output"`, `"signal"`), `path`, `issues` |
  | `"dependency"`        | a branch did not run because a branch it needs failed (only inside the outcomes of a group with `settle`) | `path`, `needs`                                 |

  ```ts
  import { EsteiraError } from "@esteira/core";

  try {
  	await checkout.run(input);
  } catch (e) {
  	if (e instanceof EsteiraError && e.code === "timeout") console.log(e.details.path, e.details.timeout);
  }
  ```
- **`failureOf(error)`** tells where it happened: `{ pipe, path, attempt, phase }`, with `phase` one of `step`, `select` (a `from` threw), `choice` (a selector or predicate threw), `snapshot` or `abort`; after a compensation, `compensation` lists the undos that failed (see [compensation (saga)](https://github.com/oyasm/esteira/blob/main/docs/guides/saga.md)).
- **Retry:** `retry: { times, delay?, when?, until? }`. `times` counts the extra attempts (the total is `times + 1`); `delay` is a number of ms or `(attempt) => ms`; `when(error)` decides whether to try again. An aborted run is never retried. Each failed attempt emits `node:retry`.
- **Polling:** `retry.until(output)` retries while the output is not what you wait for. An output it refuses fails the attempt like an error (with the same `delay` and `node:retry`; `when` does not filter it), and when no attempt is left the node fails with `EsteiraError` `"unmet"` (`details: { path, attempts }`). Annotate its parameter: the output cannot be inferred from the same literal, and the declaration checks the annotation against the output of the node. A map takes no `until` of its own (that would run every item again): put it on the `run` of each item. In JSON, `until` is a path or an expression over `$output`, the output of the attempt (`"retry": { "times": 30, "delay": 2000, "until": { "eq": ["$output.state", "done"] } }`).

  ```ts
  { status: { run: (s) => jobStatus(s.job.id), retry: { times: 30, delay: 2_000, until: (st: JobStatus) => st.done } } }
  ```
- **Timeout:** `timeout: ms` aborts the node's `ctx.signal` and rejects with `EsteiraError` code `"timeout"` (the node ends `timeout`). The node does not wait for the aborted function, so with a retry the next attempt may overlap a function that ignores its signal. `timeout: { ms, settle: true }` prevents that: the attempt still fails with `"timeout"` at once, but the retry starts only after the aborted function settles (resolves or rejects); an abort of the run stops the wait. Without a retry, `run` rejects at once, as with `timeout: ms`. JSON accepts the same object (`"timeout": { "ms": 2000, "settle": true }`).
- **Cancellation:** `run(input, { signal })` stops the run between nodes and reaches every function as `ctx.signal`.
- **Clock:** every `now`, retry delay and timeout goes through `options.clock` (the system clock by default; any object with `now()` and `sleep(ms, signal?)`), so tests can use a manual clock.


### Steps that run processes

`ctx.signal` is cooperative: Esteira aborts it (timeout, abort of the run, a failing sibling or map item) but cannot stop a process the step started. Pass the signal on, so the abort kills the process:

```ts
import { spawn } from "node:child_process";

const build = {
	run: (s: { input: Repo }, ctx: Context<Repo>) =>
		new Promise<void>((resolve, reject) => {
			const child = spawn("npm", ["run", "build"], { cwd: s.input.dir, signal: ctx.signal });
			child.on("error", (error) => (ctx.signal.aborted ? undefined : reject(error))); // a failure to spawn; an abort is settled on close
			child.on("close", (code) =>
				ctx.signal.aborted
					? reject(ctx.signal.reason)
					: code === 0
						? resolve()
						: reject(new Error(`build exited with ${code}`)),
			);
		}),
	timeout: { ms: 600_000, settle: true },
	retry: { times: 1 },
};
```

Settle the promise on `"close"`, not on the `"error"` event: on an abort Node (and Bun) emit `"error"` with an `AbortError` at once, before the process has exited, so rejecting there would let the retry start with the old process still alive. In Bun, `Bun.spawn({ cmd, signal: ctx.signal })` does the same (await `child.exited`). With a retry, prefer `timeout: { ms, settle: true }`: the attempt fails with `"timeout"` at once, but the next one starts only after the aborted process has exited, so two attempts never run the same process at the same time.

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
- an async `onSnapshot`: it must be synchronous.

As in async mode, the first error ends the run.


## Observing a run

Pass observers in `run(input, { observers })`: an observer is a function that receives each event (`run:start`, `node:start`, `node:end`, `node:retry`, `node:choice`, `node:items`, `node:undo`, `run:end`). **Values are off by default**: no event carries an input or an output unless you pass `capture` (with a `redact`). `monitor()` keeps the state of the last runs, `renderTree` and `toMermaid` draw a pipe, with or without a run, and `around` wraps every attempt of every node for a host. A host that keeps a `RunView` of its own (a UI) builds it with `createRunView(pipe.describe())` and `applyEvent(view, event)` from `@esteira/core/observe`; `specSchema` from `@esteira/core/spec` is the JSON Schema of a `PipeSpec`. All of it, with OpenTelemetry and the dashboard, is in [docs/guides/observability.md](https://github.com/oyasm/esteira/blob/main/docs/guides/observability.md).

## Snapshots and resume

A snapshot is plain data: `{ format, pipe, version, runId, input, at, state, trail }` (plus `suspended` when the run stopped at a wait). `format` is `"esteira-snapshot/2"`; snapshots without it still resume. `state` holds the output of every completed node by path, at every level; `at` is the top-level stage to resume from (`null` when the run finished).

> **Warning:** snapshots store step outputs in clear text, even when `capture` is off. `capture` only governs events. Use `encode` to mask or drop sensitive fields, or `snapshot: false` to keep a step out of the snapshot.
>
> The same holds for durable records: a `RunRecord` keeps the snapshot, the input and the output as plain values. Protect them per step with `encode` or `snapshot: false`, or encrypt them in your `RunStore` (see [durable ports](https://github.com/oyasm/esteira/blob/main/docs/guides/durable-ports.md)).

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

- **Codec:** `{ run, encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) }`, or `{ run, codec: codec(encode, decode) }` (`codec` is exported by `@esteira/core`), turns an output into plain data and back (`Date`, `Map` and class instances do not survive `JSON.stringify`); `encode` can also mask fields. `encode` and `decode` need annotated types: it is the only place without inference.
- **`snapshot: false`** leaves a step out of the snapshot; such a step runs again on resume.
- **`onSnapshot`** is called after each completed step and awaited before the next one. The guarantee is **at least once**: if the process dies after a step's side effect and before its snapshot is stored, that step runs again on resume. Steps with side effects must be idempotent; `ctx.runId` and `ctx.path` are the same on resume, so `${ctx.runId}:${ctx.path}` is a ready idempotency key.
- **If `onSnapshot` throws**, the run stops with that error, unwrapped (`failureOf(error).phase === "snapshot"`). When a step fails, `failureOf(error).snapshot` is the last snapshot (only when `onSnapshot` was given).
- **`pipe.resume(snapshot, options)`** skips completed nodes (they end with status `restored`), keeps the case a strategy had chosen, keeps completed parallel branches, and runs the rest. `run:start` has `resumed: true` and the run id of the snapshot. `resume(snapshot, { rerun: [path] })` runs the given paths again (and everything below them) although the snapshot holds them; an unknown path is a `TypeError`.
- **Snapshot mismatch:** `version` is a hash of the structure of `describe()` (names, kinds, paths, modes and cases; policies such as `retry`, `timeout` and `concurrency` do not count) plus a mark for each codec, each `snapshot: false`, each `settle` and each `needs` (only when present; the order of the names inside a list of `needs` does not matter). `resume` throws `EsteiraError` with code `"snapshot-mismatch"` when the snapshot does not fit the pipe: its `details.reason` is `"shape"` (not a snapshot), `"pipe"` (another pipe), `"version"` (the structure changed), `"path"` (an unknown path), `"items"` (the list of a map it stopped in has another length now) or `"signal"` (a signal for a path or token that is not waiting in it). Changing the body of a function without changing the structure is **not** detected.
- **Manual version:** `pipe(name, { version: "2026-11" })` (or `pipe.sync(name, { version })`, or `"version"` at the root of a JSON spec) stores that string as the snapshot `version` in place of the hash, and `resume` compares with it. Snapshots then resume across any change of the steps (bodies, order, new steps), and a different version throws `"snapshot-mismatch"` with reason `"version"`: change it when old snapshots must stop resuming. `toJSON()` writes it back. Without it, nothing changes.
- **Migrations:** `pipe(name, { version: "3", migrate: { "1": (s) => ({ ...s, version: "2", state: rename(s.state) }), "2": (s) => ({ ...s, version: "3" }) } })` carries old snapshots forward instead of refusing them. The key is the version a snapshot has (a manual version or the hash `"1:…"`); `resume` and `cancel` run the migration of that version, then of the version it returned, until the snapshot has the version of the pipe, and then check it as usual. Migrations are synchronous, pure functions of plain data (they may run more than once); what one throws rises as it is (`failureOf` phase `"snapshot"`), a result that is not a snapshot is `"snapshot-mismatch"` `"shape"` and a chain that does not move forward is `"version"`. TypeScript only: `migrate` is not part of the JSON spec. For durable runs, see [Deploying a new version](https://github.com/oyasm/esteira/blob/main/docs/guides/durable-ports.md#deploying-a-new-version).
- Storing snapshots (file, database) is up to you.


## Guides

| Guide | For |
| --- | --- |
| [Your first flow](https://github.com/oyasm/esteira/blob/main/docs/guides/first-flow.md) | declare, run, watch, fail and resume one flow |
| [JSON definitions and the editor](https://github.com/oyasm/esteira/blob/main/docs/guides/json-and-editor.md) | flows as data, `validateSpec`, expressions, the block editor, codegen |
| [Human approval](https://github.com/oyasm/esteira/blob/main/docs/guides/human-approval.md) | `wait`, `start`, `resume` with `signals`, deadlines |
| [Compensation (saga)](https://github.com/oyasm/esteira/blob/main/docs/guides/saga.md) | `undo`, `pipe.cancel`, what is and is not undone |
| [Durable runs and ports](https://github.com/oyasm/esteira/blob/main/docs/guides/durable-ports.md) | `createEngine`, implementing a `RunStore`, the contract suites |
| [Observability](https://github.com/oyasm/esteira/blob/main/docs/guides/observability.md) | monitor, `renderTree`, Mermaid, OpenTelemetry, `around`, dashboard |
| [Testing](https://github.com/oyasm/esteira/blob/main/docs/guides/testing.md) | `walker`, `replace`, `manualClock`, `deferred`, `recordEvents` |
| [Comparison](https://github.com/oyasm/esteira/blob/main/docs/comparison.md) | Effect, Temporal, XState, Inngest: when to choose another tool |

Project documents: [SECURITY.md](https://github.com/oyasm/esteira/blob/main/SECURITY.md), [CONTRIBUTING.md](https://github.com/oyasm/esteira/blob/main/CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md).

## Packages

| Package | What it is |
| --- | --- |
| `@esteira/otel` | an observer that makes one OpenTelemetry span per node, with no values in spans |
| `@esteira/http` | `fetchHandler` serves a durable engine with Web APIs; `httpTransport` is the client |
| `@esteira/ui-model` | the framework-free model of an editor or dashboard: spec operations, scope, live tree |
| `@esteira/codegen` | `toTypeScript(spec, ...)`: the TypeScript declaration of a JSON spec |
| `@esteira/dashboard` | React components to list, watch and operate durable runs |
| `@esteira/editor` | a React block editor whose state is the JSON spec |
| `@esteira/cli` | the `esteira` command: list, draw (tree, Mermaid, mermaid.live link, HTML page), run, resume and inspect pipes and snapshots |
| `@esteira/mcp` | the `esteira-mcp` server (Model Context Protocol): tools for an AI to write a JSON spec, validate, draw and generate it, and to run and inspect pipes |

Each has its own README in [`packages/`](https://github.com/oyasm/esteira/tree/main/packages). The dashboard and the editor are experimental: they are tested in a simulated DOM, not yet in every browser.

## API

Each entry exports only what a user needs to name; everything else is an option or a method of what it exports. The hover of every export, of every `RunOptions` option and of every key of a node (`retry`, `timeout`, `capture`, `codec`, `when`, `strategy`, `parallel`, ...) documents it.

| Entry             | Values                                                                                                                                                    | Types                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `@esteira/core` | `pipe` (with `pipe.sync`; a pipe has `run`, `start`, `runFrom`, `resume`, `cancel`, `describe`, `toJSON` and `.pipe(...stages)` to continue past 12 stages; `toJSON({ registry })` writes a pipe declared in TypeScript as a spec), `codec`, `failureOf`, `EsteiraError` | `Pipe`, `StateOf`, `StateAt`, `StepsOf`, `PathsOf`, `Snapshot`, `RunOptions`, `RunOutcome`, `Context`, `PipeEvent`, `Observer`, `FailureInfo` |
| `@esteira/core/observe` | `monitor`, `renderTree`, `toMermaid`, `applyEvent`, `createRunView`                                                                                                      | `RunView`, `MonitorNode`, `Description`                                                                                                       |
| `@esteira/core/spec`    | `fromJSON`, `validateSpec`, `parseExpr`, `specSchema`                                                                                                    | `PipeSpec`, `Registry`, `SpecIssue`, `Expr`                                                                                                   |
| `@esteira/core/durable` | `createEngine`                                                                                                                                            | `RunStore`, `EventStore`, `Scheduler`, `Transport`, `RunRecord`                                                                              |
| `@esteira/core/testing` | `walker`, `manualClock`, `deferred`, `recordEvents`, `memoryStore`, `memoryEvents`, `manualScheduler`, `runStoreContract`, `eventStoreContract`, `schedulerContract` | `Walker`, `WalkState`, `WalkStep`, `WalkPause`, `ManualClock`, `ManualScheduler`, `Deferred`, `EventRecorder`, `ContractApi`                |

Types that are not exported by name can still be reached from the ones that are, for example `RunOptions<P>["clock"]` for the clock interface or `EsteiraError<"declaration">["details"]`, and `EsteiraError["code"]` for the union of the error codes.

### Types

- `StateOf<P>`: the full state after the last stage.
- `StateAt<P, "payment">`: the state a top-level step receives.
- `StepsOf<P>`: the union of the top-level step names.
- `PathsOf<P>`: the union of the paths, nested ones included.
- `Snapshot<P>`: a union discriminated by `at`, with values in their encoded form.
- `RunOutcome<P>`: what `start()` gives, discriminated by `status`.

A pipe takes 12 stages per call; continue it with `.pipe(...stages)`, which gives a new pipe (`Pipe & Chainable`), or nest pipes.


## Stability

From 1.0.0, the stable group (`@esteira/core`, `@esteira/cli`, `@esteira/otel`, `@esteira/http` and `@esteira/codegen`, released together with one version) follows semver. Frozen in 1.x:

- the exports of each entry (the table above and the API of each package);
- the shapes of the node literals and the options of `run`, `start`, `resume` and `createEngine`;
- the JSON spec `"format": "esteira-spec/1"` (`toJSON` writes it; a spec without it, written before 1.0, still loads);
- the snapshot `"format": "esteira-snapshot/2"`, which reads snapshots of 0.x;
- the ports of the durable engine (`RunStore`, `EventStore`, `Scheduler`, `Transport`) and `RunRecord`;
- the engines: Node ≥ 22 and Bun ≥ 1.4.4.

A minor version may add optional options, new node shapes, and members of the open unions: the codes of `EsteiraError`, `PipeEvent`, `Job["reason"]`, the operators of `Expr`, `NodeSpec`, the codes of `SpecIssue`, `OpaqueReason`, `NodeKind` and `FailurePhase`. Each is marked `@remarks open union` in its hover: a `switch` over one needs a `default`. A removal or a change of any of the above waits for 2.0. The experimental group (`@esteira/ui-model`, `@esteira/editor`, `@esteira/dashboard` and `@esteira/mcp`) stays in 0.x with a version of its own and no such promise.

## What Esteira does not do

- **No deterministic replay.** A resume restores the outputs of finished steps from the snapshot; it does not re-execute your code to rebuild state. Changing a function body while runs are in flight is not detected.
- **Steps run at least once.** A crash between a step's effect and its checkpoint runs the step again on resume; make effects idempotent (`${ctx.runId}:${ctx.path}` is a stable key).
- **No server of its own.** The durable engine runs inside your processes, over a store, an event store and a scheduler that you implement; it ships only in-memory references for tests.
- **Concurrency is I/O concurrency.** One thread; CPU parallelism with workers is out of scope.
- **12 stages per call** (typed overloads); `.pipe(...)` continues past that. A map item and the output of an `undo` need a type annotation, because they cannot be inferred from the same object literal.
- **No going back** to an earlier step. Polling is `retry.until`, validation at the edges is `pipe(name, { input, output })`, collecting errors is `settle: true` on a node, and a durable sleep is `{ sleep }`.

## License

MIT
