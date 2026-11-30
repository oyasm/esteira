# esteira-otel

OpenTelemetry spans for [Esteira](../../README.md) pipes: one span per node, nested as the pipe is, with no value in any span. Private package, consumed by path; peer of `@opentelemetry/api`.

```ts
import { otelObserver } from "esteira-otel";

await checkout.run(input, { observers: [otelObserver()] });
// or with your own tracer: otelObserver(provider.getTracer("checkout"))
```

## What you get

- A span `pipe <name>` for the run, a child of the active span (it nests in an HTTP span when a context manager is registered).
- One span per node, named `<kind> <path>` (`step user`, `parallel (profile+orders)`, `pipe profile`, `step profile/raw`, `strategy payment`), with its parent set explicitly: parallel branches under their group, nested pipes under their node, strategy cases under the strategy.
- Retries keep one span per node, with a `retry` event per failed attempt.
- Unchosen strategy cases and skipped nodes make no span. Nodes restored by `resume` make zero-length spans with `esteira.outcome = "restored"`. Nodes still open when the run ends are closed with `aborted`.

## Attributes

| Attribute                           | On                        | Value                                                                                                          |
| ----------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `esteira.pipe`                      | every span                | pipe name                                                                                                      |
| `esteira.path`                      | node spans                | node path                                                                                                      |
| `esteira.kind`                      | node spans                | `pipe`, `step`, `parallel`, `strategy` or `when`                                                               |
| `esteira.attempt`                   | node spans                | last attempt (0 for restored nodes)                                                                            |
| `esteira.outcome`                   | every span                | `ok`, `error`, `timeout`, `aborted`, `skipped` or `restored` for nodes; `ok`, `error` or `aborted` for the run |
| `esteira.choice`                    | strategy and `when` spans | chosen case                                                                                                    |
| `esteira.error.name`                | failed spans              | the error's name                                                                                               |
| `esteira.run_id`, `esteira.resumed` | run span                  | run id, resumed or not                                                                                         |

Failures (`error`, `timeout`) set the span status to `ERROR` with the error name as message; success leaves the status unset.

## Never a value

No input, output, captured value or error message ever reaches a span, even when the run has `capture` on. The only thing taken from an error is its name.

## Limit

The node span is not made the active span while the step function runs (the event contract has no hook around a node), so spans created inside a step, by instrumented libraries for example, do not nest in it automatically.

## Tests

`bun test --cwd packages/otel` (from the repository root: `bun run test:otel`).
