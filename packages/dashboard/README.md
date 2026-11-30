# @esteira/dashboard

React components to watch and operate [Esteira](../../README.md) durable runs (`@esteira/core/durable`). Install: `npm install @esteira/dashboard`; peers: `@esteira/core`, `react` and `react-dom` ^19. No other UI library: the components carry a small stylesheet (light and dark by `prefers-color-scheme`).

Every component talks only to a `Transport`: `httpTransport` from [`@esteira/http`](../http/README.md) against a remote engine, or a local adapter over the server side of the protocol:

```ts
const transport: Transport = {
	request: (command) => engine.handle(command),
	subscribe: (filter, onEvent) => engine.subscribe(filter, onEvent),
};
```

The tree and the timeline are built from the recorded events, so they want an `EventStore` in the engine (`memoryEvents()` from `@esteira/core/testing` in development). Without one the history is empty: the timeline is empty, and the tree of a stopped run (suspended, failed, finished, cancelled) is drawn from the trail of the last snapshot of its record (status, attempts, duration and chosen case of each finished node, and its waits), under a notice that says so; map items and captured values are not shown then.

## One stream per transport

The components share their live state: every component and hook on one `Transport` object listens to a single unfiltered `transport.subscribe` (opened with the first one, closed after the last one leaves) and routes the events by run on the client, and every component on one run reads one shared feed, refreshed by a single pull per change (`get`, `history` after the events already held, and `describe` once). A page with the run list and a selected run (actions, tree, timeline) keeps one SSE connection, so over HTTP/1.1 (6 connections per host) the commands are never queued behind streams. Pass the same `Transport` object to every component to share it; each new event is folded onto the last tree, not the whole history again.

## Components

```tsx
import { DashboardStyles, RunActions, RunList, RunTimeline, RunTree } from "@esteira/dashboard";
import { httpTransport } from "@esteira/http";

const transport = httpTransport("/api");

<DashboardStyles />   {/* the stylesheet, once */}
<RunList transport={transport} filters={{ status: "suspended" }} onSelect={setRunId} />
<RunTree transport={transport} runId={runId} />
<RunTimeline transport={transport} runId={runId} />
<RunActions transport={transport} runId={runId} schemas={{ approval: approvalSchema }} />
```

- `RunList`: runs in a table, with a pipe filter and a status filter (`filters` sets the initial ones), paging by cursor (`pageSize`, default 25; "Load more"), and live: runs that start or end update their row. `onSelect(runId)` on a row click.
- `RunTree`: the tree of the run, live. The description comes from the `describe` command and the events from `history` plus `subscribe`, folded by `applyEvent` (`@esteira/core/observe`), so it equals what `monitor()` shows. Each node has the status symbol of `renderTree` (`✓ ✗ ▶ ⏸ ↶ ...`), its kind, the attempt when it retried, the case a strategy chose, `done/total` for a map, its duration, its error and, in a `values` disclosure, the input and output the engine captured (already redacted by the server: `createEngine({ capture, redact })`).
- `RunTimeline`: one line per recorded event, with the time since the first.
- `RunActions`: for a suspended run, each wait with **Approve** and **Reject**; for a failed run, **Retry**; for a suspended or failed run, **Cancel run** (runs the undo steps, after a confirmation). The answer of a wait is a form when `schemas` has a JSON Schema for its path (an object of string, number, integer, boolean or enum fields; `~` stands for any map index: `"items/~/ok"`), otherwise a JSON textarea. Approve sends `{ approved: true, ...form }` and Reject `{ ...form, approved: false }`; change them with `approvePayload` and `rejectPayload`. The wait validates the answer on the server: when its `validate` throws, the engine refuses the signal (`engine.signal` rejects with that error and the run stays suspended), and the card of the wait shows the message and keeps the form for a new try. `onChange(run)` after each action that worked.

The hooks behind them are exported too: `useRuns`, `useRunRecord` and `useRunView`.

## The example app

```sh
bun run dashboard:dev   # http://localhost:3000, PORT=... to change it
```

`packages/dashboard/app/server.ts` creates an in-memory engine (`memoryStore`, `memoryEvents`) with three pipes (`refund` stops at an approval, `thumbnails` maps over a list, `booking` fails and compensates on cancel), seeds a few runs, mounts `fetchHandler` at `/api` and serves `app/index.html` with `Bun.serve({ routes })`. `app/app.tsx` is the run list on the left and, for the selected run, its actions, tree and timeline on the right. `app/local-transport.ts` is the 10-line adapter used by the tests.

There is no authentication: put yours in front of `/api` (see `@esteira/http`).

## Tests

`bun run test:dashboard`: `bun:test` with happy-dom (preloaded by `bunfig.toml`) and `react-dom/client` inside `act`; the list runs over a scripted fake transport, the tree, timeline and actions over a real engine through the local adapter (with and without an `EventStore`); a page test counts the `subscribe` calls of a list with a selected run (at most one), and a contract test checks the status symbols against `renderTree`.
