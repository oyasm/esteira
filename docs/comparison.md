# Esteira compared with other tools

Esteira is a small TypeScript library for flows of named, typed steps that you can inspect, resume, pause for a person and (with ports you implement) keep across restarts. It is not the only way to do that, and for many jobs it is not the best one. This page says what each neighbour does well, when to pick it instead, and what Esteira deliberately does not do.

The descriptions of other tools are short and from their public positioning; check their documentation for the current details. There are no performance comparisons here: they would depend on the workload and the setup, and none was measured.

## What Esteira does not do

Read this first; it decides most choices.

- **No deterministic replay.** A resume restores the outputs of finished steps from a snapshot and runs the rest. It does not re-execute your workflow code against a recorded history. The price: you must keep the pipe structure compatible with the runs in flight (a structural change is a `"snapshot-mismatch"` unless you pin `version`), and a changed function body is not detected.
- **At-least-once per step.** A crash after a step's side effect and before its checkpoint runs the step again. Effects must be idempotent; `${ctx.runId}:${ctx.path}` is a stable key. There is no exactly-once.
- **No server of its own.** There is no service to deploy, no queue, no timers, no database. The durable engine runs in your processes over a `RunStore`, `EventStore` and `Scheduler` that you implement (in-memory references exist for tests only). Reliability of delivery, scheduling and storage is whatever you build or buy.
- **Concurrency is I/O concurrency.** One thread; `parallel` and `map` overlap waiting, not computation.
- **Twelve stages per call.** The typed overloads stop at 12 stages; you continue with `.pipe(...)` (1 to 12 more per link) or nest pipes.
- **Some annotations are required.** The item of a `map` and the output parameter of an `undo` cannot be inferred from the same object literal, so you annotate them. The same holds for `encode` and `decode`.
- **No dashboard-as-a-service, no multi-tenant control plane, no SDKs for other languages.** The dashboard and editor are React components you embed.

## Effect

Effect is a complete functional runtime for TypeScript: typed errors and requirements in the type of every computation, resource scoping, structured concurrency with fibers, scheduling, streams, and a large ecosystem.

- **Choose Effect** when you want that whole model: errors and dependencies tracked in types, interruption and resource safety everywhere, fiber-based concurrency, and a coherent library for the rest of the program, not only for orchestrated flows.
- **Choose Esteira** when you want ordinary `async` functions and `try/catch`, with the flow as a visible structure: named steps, a typed accumulated state, a monitor, snapshots. User errors rise unwrapped, so `instanceof` works as it always did. The learning cost is a few object-literal node forms, not a new programming model.

Esteira does not track error types or requirements, has no fibers and no resource scopes (`ctx.signal` is the cancellation mechanism).

## Temporal

Temporal is a durable-execution platform: a server (self-hosted or a cloud service) keeps the history of each workflow, workers replay your code deterministically against it, and activities, timers, signals, queries, versioning and long-running workflows are first-class, with SDKs in several languages.

- **Choose Temporal** for long-lived, high-volume, business-critical workflows where you want the platform to guarantee durability, timers and delivery, and you can run (or pay for) the service and accept the determinism rules of workflow code.
- **Choose Esteira** when the flow lives in your own service, you do not want a separate platform, and snapshots at step boundaries are enough. You keep ordinary code (no determinism constraints on step bodies) and own the store.

Esteira's durable engine is a small lease-by-compare-and-set loop over your store. It has no replay, no history-based versioning (you pin a `version` string or accept the structural hash), no workers or task queues.

## XState

XState models behaviour as state machines and statecharts: explicit states, events, transitions, guards, hierarchy and the actor model, with tooling to visualize and simulate machines.

- **Choose XState** when the problem is reactive: a UI, a protocol, a process that moves between states in response to many kinds of events, possibly cycling, with parallel regions and history states.
- **Choose Esteira** when the problem is a pipeline: a mostly forward sequence of steps with branching, fan-out and compensation, where each step needs the typed results of those before it.

Esteira has dependencies between the branches of a group (`needs`, a DAG), but no cycles or arbitrary transitions (it has no "go back to an earlier step"), no events other than signals to a `wait`, and no actor model.

## Inngest

Inngest is an event-driven durable-function platform: functions are triggered by events or schedules, steps (`step.run`, sleeps, waits for events) are memoized by the service, and the platform provides queueing, retries, concurrency and rate controls, and a dashboard.

- **Choose Inngest** when you want a managed (or self-hosted) service to deliver events, queue work, schedule and retry, with step memoization handled for you and observability included.
- **Choose Esteira** when you want the flow definition to be data you can inspect and render (`describe()`, JSON specs, a block editor), typed state across steps, and no external service in the path.

Esteira has no event bus, no queue, no scheduler and no rate limiting of its own; a `Trigger` and a `Scheduler` are ports you implement.

## Summary

| You need | Look first at |
| --- | --- |
| a whole functional runtime with typed errors and resources | Effect |
| a durable-execution platform with replay, timers and history at scale | Temporal |
| a statechart for reactive behaviour with cycles | XState |
| managed event-driven functions with queueing and scheduling | Inngest |
| a typed, inspectable pipeline in your own service, with resume, approval and compensation, over a store you control | Esteira |
