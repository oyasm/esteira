# Observability: monitor, renderTree, mermaid, otel, around

Every run emits events. Everything on this page is built from them: the in-memory monitor, the text tree, the Mermaid diagram, OpenTelemetry spans and the dashboard.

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

## `monitor()`

`monitor()` (from `@esteira/core/observe`) is an observer that keeps the state of the last runs in memory:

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

## Hooks for a host: `around`, `retry: false`

```ts
await checkout.run(input, {
	// wraps every attempt of every node: groups, nested pipes, strategies and whens included
	around: (node, next) => withTransaction(node.path, next),
	retry: false, // no node retries in this run (its timeouts still apply)
});
```

`around(node, next)` receives `{ path, name, kind, pipe, runId, attempt }` (never a value) and `next()`, which runs the node and returns what it returns (a value or a promise). It runs after `node:start` of each attempt. An error thrown by the hook is the error of the node; one that comes out of `next()` passes unchanged. In a sync pipe the hook must be synchronous (a promise is an `EsteiraError` `"sync-violation"`). The `ctx` handed to a function is frozen. `@esteira/otel` uses `around` to make the span of the node the active one.

## `renderTree` and `toMermaid`

`renderTree` and `toMermaid` come from `@esteira/core/observe`. `renderTree(pipe.describe(), run?)` returns the tree as text (see the quick start); with a `RunView` from the monitor it shows status, chosen case, attempts and duration of each node. Without a run:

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

`toMermaid(pipe.describe(), run?)` returns a Mermaid flowchart, with a class per status when a run is given:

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

## OpenTelemetry

`@esteira/otel` (`packages/otel`, private, peer `@opentelemetry/api`) is an observer that makes one span per node, nested as the pipe is, and never puts a value in a span (no input, output, captured value or error message; only the error name):

```ts
import { otelTracing } from "@esteira/otel";

await checkout.run(input, otelTracing()); // observers + around, as one options object
```

`otelTracing()` also passes `around`, so the span of a node is the active span while the step runs and a span created inside the step (by your code or an instrumented library) is its child; that needs a context manager registered with OpenTelemetry. `otelObserver()` is the observer alone. See [packages/otel/README.md](../../packages/otel/README.md) for the attributes.

## Dashboard

`@esteira/dashboard` (`packages/dashboard`, React) lists durable runs, draws their live tree and timeline, and approves, rejects, retries or cancels them, always through a `Transport` (`@esteira/http` against a remote engine, or a local adapter). It needs an engine with an `EventStore`. See [packages/dashboard/README.md](../../packages/dashboard/README.md) and `bun run dashboard:dev`.

## Which one to use

| You want | Use |
| --- | --- |
| to know where a run is, in the same process | `monitor()` and `renderTree` |
| a diagram for a document | `toMermaid` |
| a view of your own (a UI, a log) | the events themselves, folded with `applyEvent` from `@esteira/core/observe` |
| traces next to the rest of your system | `@esteira/otel` |
| to wrap every attempt (a transaction, a lock, a context) | `around` |
| to see and operate runs of many processes | the durable engine, `@esteira/http` and `@esteira/dashboard` |
