# @esteira/otel

OpenTelemetry spans for [Esteira](../../README.md) pipes: one span per node, nested as the pipe is, with no value in any span. Install: `npm install @esteira/otel`; peer of `@opentelemetry/api`.

```ts
import { otelObserver, otelTracing } from "@esteira/otel";

await checkout.run(input, otelTracing());
// or with your own tracer: otelTracing(provider.getTracer("checkout"))
// spans only, without the active span: { observers: [otelObserver()] }
```

## What you get

- A span `pipe <name>` for the run, a child of the active span (it nests in an HTTP span when a context manager is registered).
- One span per node, named `<kind> <path>` (`step user`, `parallel (profile+orders)`, `pipe profile`, `step profile/raw`, `strategy payment`), with its parent set explicitly: parallel branches under their group, nested pipes under their node, strategy cases under the strategy.
- The span of a node is the ACTIVE span while the node runs (`otelTracing()` passes `around` to the run; a context manager must be registered), so a span created inside a step, by your code or by an instrumented library, is a child of the node span.
- A compensation (saga) gets one span per undo, `undo <path>`, directly under the run span, with `esteira.undo = true`, `esteira.outcome` `undone` or `error` (status `ERROR` with the error name), and the duration of the undo. `pipe.cancel(snapshot, { observers })` runs under a resumed run span (`esteira.resumed = true`), so its undo spans nest under a `pipe <name>` span as well.
- Retries keep one span per node, with a `retry` event per failed attempt.
- Unchosen strategy cases and skipped nodes make no span. Nodes restored by `resume` make zero-length spans with `esteira.outcome = "restored"`. Nodes still open when the run ends are closed with `aborted`.

## Attributes

| Attribute                           | On                        | Value                                                                                                                                                      |
| ----------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `esteira.undo`                      | undo spans                | `true`                                                                                                                                                     |
| `esteira.pipe`                      | every span                | pipe name                                                                                                                                                  |
| `esteira.path`                      | node spans                | node path                                                                                                                                                  |
| `esteira.kind`                      | node spans                | `pipe`, `step`, `parallel`, `strategy` or `when`                                                                                                           |
| `esteira.attempt`                   | node spans                | last attempt (0 for restored nodes)                                                                                                                        |
| `esteira.outcome`                   | every span                | `ok`, `error`, `timeout`, `aborted`, `skipped`, `suspended` or `restored` for nodes; `undone` or `error` for undos; `ok`, `error` or `aborted` for the run |
| `esteira.choice`                    | strategy and `when` spans | chosen case                                                                                                                                                |
| `esteira.error.name`                | failed spans              | the error's name (`EsteiraError:<code>` for a failure of the library)                                                                                      |
| `esteira.run_id`, `esteira.resumed` | run span                  | run id, resumed or not                                                                                                                                     |

Failures (`error`, `timeout`) set the span status to `ERROR` with the error name as message; success leaves the status unset.

## Never a value

No input, output, captured value or error message ever reaches a span, even when the run has `capture` on. The only thing taken from an error is its name.

## Tests

`bun test --cwd packages/otel` (from the repository root: `bun run test:otel`).
