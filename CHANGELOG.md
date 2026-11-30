# Changelog

## Unreleased (0.8)

- Fix: `applyEvent` on a view bound to a run (`createRunView(description, "r1")`) now ignores the `run:start` of another run of the same pipe; only an unbound view (`""`) adopts the first run. New script `check:packages` type-checks every `packages/*` with a `tsconfig`, and joins the gate.

- **Behaviour change:** a signal whose payload the `validate` of its wait refuses no longer fails the run; it refuses the signal. `pipe.resume(snapshot, { signals })` validates every payload before any step runs; when a `validate` throws (or rejects), resume rejects (a sync pipe throws) with that same error, `failureOf(error)` is `{ pipe, path: <the wait>, attempt: 1, phase: "signal" }` (new `FailurePhase` `"signal"`), no step runs, nothing is compensated, no event is emitted and the snapshot stays valid to resume again. With signals for several waits, one refused payload refuses them all. Previously the wait failed (`phase: "step"`, `node:end` `"error"`) and the run ended `"error"`. In `esteira/durable`, `engine.signal` validates before claiming the run: it rejects with the same error and writes nothing (the record stays `"suspended"`, same revision; validate runs once, not again in the resume); `engine.handle` replies an error with `details: { phase: "signal", path }`, and `esteira-http` maps it to 422 whatever the class of the error. Code that switches exhaustively over `FailurePhase` sees the new member.
- npm publishing checklist (the package stays `"private": true`; nothing is published). `package.json` gains `keywords` and `files` (`dist`, `README.md`, `LICENSE`, `CHANGELOG.md`). New scripts: `pack:check` (builds, runs `npm pack --dry-run --json` and checks that the tarball holds only `dist/**`, the README, LICENSE, CHANGELOG and `package.json`, that every `exports` target is in it, that no test, fixture or `.tmp` file is, and that the exports of the generated `.d.ts` equal `tests/api/api.snapshot.txt`) and `smoke:tarball` (installs the packed tarball in an empty project and runs the five entries on Node 22 and on Bun). `docs/plans/publicacao.md` lists what each `packages/*` still needs to publish.
- TODO before publishing: fill `repository`, `homepage` and `bugs` in `package.json` (left out on purpose: no URL is defined yet), remove `"private": true`, and pick the version.

- Documentation for opening the project (nothing published, the package stays private): the README is reorganized (what it is, install by path, a short quick start, concepts, node reference, index of guides and packages, what Esteira does not do); new guides in `docs/guides/` (first flow, JSON and the editor, human approval, saga, durable ports with a `RunStore` implementation, observability, testing); `docs/comparison.md` (Effect, Temporal, XState, Inngest); `SECURITY.md` and `CONTRIBUTING.md`. No code change.
- `esteira-ui-model`: exports the pointer helpers (`parsePointer`, `getAt`, `childPointer`, `isRecord`, `updateAt` with an `isRoot` guard instead of a cast, `setAt`, `isPipeSpec`) and the operations the editor did by hand: `addBranch`, `removeBranch`, `renameCase` and `replaceNode`, plus `freeStepName` and `policyKeysOf(kind)`, which reads the policy keys of a block from `specSchema` (`setPolicy` uses it, so the table in the model is gone). **Behaviour change:** `removeBranch` refuses to remove the last branch of a parallel stage (the editor used to allow it and showed the spec as invalid). Casts in the model became guards.
- `esteira-editor`: uses the model for branches, cases, kind changes and policy keys (no probing of `setPolicy`); its own `json.ts` is gone. Accessibility: stage buttons are named by step (`move charge up`, `remove profile+orders`; they were `move 0 up`), the policy button is named by block and has `aria-pressed`, the issues of a block are a `role="status"` region described by `aria-describedby`, and only the new `.drag-handle` of a stage is draggable (the row is no longer). Styles for `.drag-handle` belong to the app.
- `esteira-editor` example app: `bun run editor:dev` now runs `app/server.ts` (in-memory engine, `esteira-http` under `/api`, `POST /api/pipes` registers the spec with `pipe.fromJSON` and answers 422 with the issues of an invalid one). The page shows the editor next to the `esteira-dashboard` components over `httpTransport`: Run registers and starts the spec, a wait is approved from the UI and the tree follows live. `app/roundtrip.test.ts` (in `test:editor`) covers it over HTTP, including a refused signal that leaves the run suspended. `.drag-handle` has its style (`cursor: grab`). No change in the core.


- `esteira-dashboard`: the components on one `Transport` share one live stream (a single unfiltered `subscribe`, routed by run on the client) and one feed per run (`get`, `history` and `describe` in a single pull per change); a page with the run list and a selected run opened about 6 SSE streams and now opens one, so HTTP/1.1 no longer queues the commands. `RunTree` folds only the new events onto the last tree. Without an `EventStore` in the engine, the tree of a stopped run comes from the trail of the snapshot of its record (it showed every node pending), with a notice; `useRunView` gains `fromSnapshot`. A failed `describe` shows its error (the tree said "Loading..." forever). A signal refused by the `validate` of the wait shows its message on the card of the wait and keeps the form (the core now refuses such a signal and keeps the run suspended). `useRuns` no longer listens again on "Load more".## Unreleased (0.7)

- New private package `esteira-dashboard` (`packages/dashboard`, script `test:dashboard`; peers `esteira`, `react` and `react-dom` ^19; no other UI library, own CSS with a light and a dark theme): React components that talk only to a `Transport` of `esteira/durable` (`httpTransport` from `esteira-http`, or any adapter over `engine.handle` and `engine.subscribe`). `<RunList transport filters? pageSize? onSelect? />` (filters by pipe and status, paging by cursor, follows runs that start and end), `<RunTree transport runId />` (the description of the pipe plus the events folded by `applyEvent`: the same symbols as `renderTree`, attempts, chosen case, `done/total` of a map, durations, errors and the captured values) and `<RunTimeline transport runId />`, `<RunActions transport runId schemas? approvePayload? rejectPayload? onChange? />` (Approve and Reject send a signal to each wait, with a form made from a JSON Schema of the answer when one is given by wait path, otherwise a JSON textarea; Retry for a failed run; Cancel with a confirmation, which compensates), with the hooks `useRuns`, `useRunRecord` and `useRunView` and `<DashboardStyles />`. The tree and the timeline need an `EventStore` in the engine. `bun run dashboard:dev` serves a standalone app (in-memory engine with three example pipes, `fetchHandler` under `/api`) with `Bun.serve` routes.

- `esteira/observe` gains `applyEvent(view, event)` and `createRunView(description, runId?)`: the pure reducer of the monitor, for a host that keeps a `RunView` of its own from a stream of events (a UI). `applyEvent` gives a new view and never changes the one it gets; events of another run are ignored. `monitor()` folds with the same code, so both show the same run.
- `esteira/spec` gains `specSchema`: the JSON Schema (draft 2020-12) of `PipeSpec`, to check the shape of a spec outside the library. It does not know registries: names, paths and expressions are still checked by `validateSpec`.
- New private package `esteira-ui-model` (`packages/ui-model`, script `test:ui-model`; peer `esteira`, no framework): `RegistryManifest`, `validateSpecWith(spec, manifest)` (`validateSpec` against a ghost registry), `scopeAt(spec, pointer, manifest)` (the `$paths` in scope, with JSON Schemas), immutable and total block operations (`insertStage`, `moveStage`, `removeStage`, `renameStep`, `wrapInParallel`, `unwrapParallel`, `convertToMap`, `setPolicy`; an invalid one gives `{ spec, issues }` and does not throw), `selectBlock(spec, pointer)`, `liveTree(description, events)` and `blocksOf(spec)` (the flat column, with lanes for parallel branches and strategy cases).
- New private package `esteira-editor` (`packages/editor`, scripts `test:editor` and `editor:dev`; peers `esteira`, `react` and `react-dom` ^19, on `esteira-ui-model`): `<SpecEditor spec manifest onChange />`, a controlled React block editor whose state is the JSON spec. One block per node in a vertical column (use with a function picker and a `from` template, value, when, strategy and parallel with one lane per case or branch, map, wait, inline or registered pipe, undo on the step), an expression builder with a text field read by `parseExpr` (errors show their position) and `$path` suggestions from `scopeAt`, a policy panel (retry, timeout, capture, codec, snapshot), drag and drop to reorder and buttons to insert, remove, wrap in parallel, unwrap and convert to map, all through the operations of the model; renaming a step renames what reads it. The issues of `validateSpecWith` show on the block they point at, and an invalid spec stays editable. Its only output is the spec (`onChange`, copy JSON, download). The example app (`bun run editor:dev`) shows the live JSON and runs the spec with `pipe.fromJSON` over an in-memory registry, printing `renderTree`.

- New private package `esteira-codegen` (`packages/codegen`, script `test:codegen`): `toTypeScript(spec, { imports, typeNames?, exportName?, style? })` gives the TypeScript source that declares the pipe of a JSON spec with `pipe<Entry, Output>(name, { version? })(...)` and node literals: a `use` calls the imported function with its `from` and the ctx, templates and expressions are inline code with the semantics of `fromJSON` (local helpers, nothing new in the core), registered pipes, codecs and retry conditions are imports and inline pipes consts. A spec of more than 12 stages is split in parts of at most 12 mounted in order, with the accumulated state passed from part to part. An equivalence test runs the generated module of every golden and example spec, type-checked by `tsc`, next to `fromJSON`. No change in the core.
## Unreleased (0.6)

- New private package `esteira-http` (`packages/http`, script `test:http`): `fetchHandler(engine, { basePath?, maxBodyBytes?, heartbeatMs? })` serves an engine with Web APIs only (`POST /commands` answers the `Reply` of `engine.handle`, with the status mapped from the error: 404 missing, 409 revision or status, 422 snapshot-mismatch, 400 invalid input, 413 body too large, 500 otherwise; `GET /events?runId=&pipe=` is an SSE stream with a 15 s heartbeat), and `httpTransport(baseUrl, { fetch?, headers?, backoff? })` is a `Transport` over it (SSE read with `fetch`, reconnecting with backoff). No built-in authentication: the host puts it in front.

- `esteira/testing` gains in-memory references of the durable ports, for tests and development only: `memoryStore()` (RunStore: atomic create over runId and idempotencyKey, compare-and-set update, `findWait` over suspended runs, `list` in creation order with an opaque cursor, copies in and out), `memoryEvents()` (EventStore) and `manualScheduler()` (`due(now)`, `fireDue(engine, now)`). New contract suites `runStoreContract(make, api?)` and `schedulerContract(make, api?)` for anyone implementing a store or scheduler; they take `{ describe, test, expect }` or use the runner's globals. Types `ManualScheduler` and `ContractApi`.- New entry `esteira/durable`: `createEngine({ pipes, store, events?, scheduler?, clock?, capture? })` runs pipes so that they survive the process, over ports the host implements (the library ships no database, queue or timer). Types `RunStore` (`create`, `get`, `update(record, expectedRevision)` as compare-and-set, `findWait`, `list`), `EventStore` (`append`, `read`), `Scheduler` (`schedule`, `cancel`), `Transport` (`request(command)`, `subscribe`) and `RunRecord`; `Trigger`, `Command` and `Reply` are reachable from them. The engine has `start` (with `idempotencyKey`), `signal` (by token or by run and path), `retry`, `cancel` (compensates), `fire(job)` (delivers a due `Scheduler` job; wait deadlines are scheduled as `"deadline"` jobs and cancel the run), `get`, `list`, `history`, `subscribe`, `connect(trigger)` and `handle(command)` (the server side of a `Transport`). Every write is a compare-and-set over the record revision, so engines may share a store: the loser stops without writing. Runs execute with `compensate: false`: a failed run stays `"error"` to be retried or cancelled. Steps run at least once; `${ctx.runId}:${ctx.path}` is their idempotency key. Recorded events carry errors as `{ name, code?, message }` and values only with `capture` (after its `redact`).
- New `EsteiraError` code `"conflict"` (`details.reason`: `"missing"`, `"revision"` or `"status"`; `details.runId`, `token?`, `status?`), thrown by the durable engine. Code that switches exhaustively over `EsteiraError["code"]` sees the new member.

## Unreleased (0.5)

- esteira-otel: `undo <path>` spans now last as long as the undo (they were zero-length), and the undos of `pipe.cancel` appear under a `pipe <name>` span with `esteira.resumed = true`.

- Compensation consistency: after compensating, a failed run hands `onSnapshot` one last snapshot with the `"undone"` entries in its trail, and `failureOf(error).snapshot` is that one. `pipe.cancel` skips nodes whose last trail entry is `"undone"` (cancelling the snapshot of a run that compensated itself no longer undoes twice), and `resume` runs them again (with what lies within them and the nodes around them) instead of restoring them. A branch of a failing `parallel`, an item of a failing `map` with `concurrency`, or a node inside a timed-out attempt that completes after the failure is now undone too: the run waits for the work already started (that may complete something with an undo) before compensating, so such a node that never settles holds the failure back. **Behaviour change:** a retry now undoes what the failed attempt completed below the node before the next attempt (previously only the last attempt was undone, when the run failed); a failed undo there goes to `failureOf(error).compensation`. `pipe.cancel` now emits `run:start` (`resumed: true`) and `run:end` (`"ok"`, or `"error"` with the first failed undo) around its `node:undo` events, so the monitor shows it.
- Spec expressions: `{ "and": [] }` and `{ "or": [] }` and an `in` whose right side is not a path or a `{ "$literal": [...] | {...} }` are now `invalid_expr` issues (and `parseExpr` refuses them); the evaluator stays total and still reads an empty `and` as true and an empty `or` as false. The syntax errors of `parseExpr` now read `esteira: invalid expression at position N: ...` (they were `Invalid pipe spec "?": ...`); `code` stays `"invalid-spec"` and the issue is unchanged, with `details.pipe` now `""`.
- JSON specs: `{ when, run: { use, undo }, retry }` is accepted, like the TypeScript literal (`undo` no longer counts as policy given on both); `undo` on both the when and its run is still `invalid_policy`.

- Compensation (saga): `undo` on `{ run, ...policy }`, `{ when, run, ...policy }`, `{ pipe, from }`, a strategy case and the `run` of a map (one per item); JSON `"undo": { "use": "<registry function>" }` on `use`, `pipe`, `value` and `when` nodes (the registered function gets `(output, ctx)`). When a run fails (an error, a timeout, an abort), it calls `undo(output, state, ctx)` of every node that completed (`ok`, or `restored` after `resume`), last completed first, one at a time, nested pipes, parallel branches and map items included, with a `ctx.signal` that is never aborted; then it rejects with the original error (same object). A failed undo does not stop the others and goes to the new `failureOf(error).compensation` (`{ path, error }[]`); `start()` gives it as `outcome.compensation`. Suspended and successful runs compensate nothing; a branch that failed in a group with `settle` is not undone. New event `node:undo` (`path`, `status` `"ok" | "error"`, `duration`) before `run:end`, new status `"undone"` (trail, monitor, `renderTree` `↶`, a `toMermaid` class, an `undo <path>` span in `esteira-otel`). `RunOptions.compensate: false` turns it off. Types: the output parameter is annotated (or the undo is a declared function) and checked against the output of `run`; the state is inferred (annotated in a map item); a sync pipe needs a sync undo. The undo is not part of the snapshot `version`.
- `pipe.cancel(snapshot, options?)` compensates a suspended run (or one that failed with `compensate: false`) from its snapshot without running any step: the completed nodes of the snapshot, in reverse order of its trail, outputs decoded by their codec. Gives `{ compensated, failed }` (a promise in an async pipe); `options.observers` get `node:undo`. A resumed run that fails compensates the nodes it restored too.
- Wait (suspension): `{ approval: { wait: { data?, validate?, deadline? } } }` (JSON: `{ "wait": { "data"?: Template, "validate"?: "<registry function>", "deadline"?: number } }`) stops the run until a signal answers it. New kind `"wait"` and status `"suspended"`: without a signal the wait ends `"suspended"` (`node:end`), what does not depend on it runs to its end (sibling branches of a `parallel`, other items of a `map`, which may suspend too), the next stages of the level do not run, and the run ends with `run:end` `"suspended"`. `run()` rejects with `EsteiraError` `"suspended"` (`details.snapshot`, `details.waits`: `{ path, token, data?, deadline? }[]`, the token random, the deadline the suspension time on the run clock plus the declared ms); the snapshot is built even without `onSnapshot` and is also handed to it. The output type is what `validate` returns (`unknown` without it), in `StateOf`, `StateAt` and `Snapshot`. Works in `pipe.sync` (no promise). The library never sleeps on `deadline`.
- `pipe.start(input, options)` runs like `run` but never rejects (a sync pipe never throws) and gives a `RunOutcome<P>`: `{ status: "ok", output }`, `{ status: "suspended", snapshot, waits }` or `{ status: "error", error, snapshot? }`.
- `resume(snapshot, { signals: { [pathOrToken]: payload } })` (new `RunOptions.signals`, ignored by `run`): each payload goes through the `validate` of its wait (its error is the error of the wait, `failureOf(error).path` at the wait); a wait still without a signal suspends again with the same token, data and deadline; a key that is not waiting is `EsteiraError` `"snapshot-mismatch"` with the new reason `"signal"`.
- `renderTree` shows `⏸ suspended`, `toMermaid` has a `suspended` class, the monitor has the run status `"suspended"`, `esteira-otel` ends the spans with `esteira.outcome = "suspended"` and no error status.
- **BREAKING:** snapshots carry `format: "esteira-snapshot/2"`, and the snapshot of a suspended run carries `suspended: { [path]: { token, data?, deadline? } }` and `"suspended"` entries in its trail. Snapshots without `format` (taken before 0.5) are still read and resumed; an unknown `format` is `"snapshot-mismatch"` `"shape"`. The snapshot `version` (the structural hash) does not change: a pipe without waits keeps the version it had, so stored snapshots still match. Code that compares whole snapshots with deep equality sees the new key.
- **BREAKING:** the root type `EsteiraErrorCode` gave its place in the type budget to `RunOutcome`; use `EsteiraError["code"]`.

- Parallel with settle: `{ parallel: {...}, concurrency?, settle: true }` (and `"settle": true` on a JSON parallel stage). Each branch enters the state as `{ ok: true, value }` or `{ ok: false, error }` (typed: `s.a` is `{ ok: true; value: A } | { ok: false; error: unknown }`); a failing branch no longer cancels its siblings, ends `"error"` in the events and the trail, and the group ends `"ok"`. An abort of the run or an error from `onSnapshot` still fails it. Works in sync pipes (branches in order). Snapshots store a failure as `{ ok: false, error: { name, message } }` and `resume` restores it as such; `settle` is part of the snapshot `version` and shows in `describe()` (`policy.settle`) and `renderTree`.
- Map: `{ map: (s, ctx) => list, run, concurrency?, settle?, retry?, timeout?, capture? }` (JSON: `{ "map": "$path" | Expr, "run": node, ... }`) runs `run` once per item and adds the list of results (`R[]`, or outcomes with `settle`). New kind `"map"`; each item runs at `path/~i` (events with the kind of `run`), in a level whose state is `{ input: item }`, with `ctx.parent` the state around the map and the new `ctx.index`. A pipe given as `run` gets the item as entry. Items run one at a time by default; `concurrency` (async only) lets more run. Without `settle` a failing item cancels the others and fails the map with the original error. Snapshots keep one record per finished item and the length of the list at the map's path while it runs; on resume a list of another length is `EsteiraError` `"snapshot-mismatch"` with the new reason `"items"`. `describe()` gives the map one template child `~`; `replace` accepts template paths (`"items/~/x"`, every item) and item paths (`"items/~2/x"`). New event `node:items` (the length of the list); `MonitorNode.items`; `renderTree` and `toMermaid` print `done/total` for a map, and `renderTree` lists the items that did not end well; `esteira-otel` opens a span per item under the map span and sets `esteira.items`. Limit: the item type is not inferred in an inline `run`, which annotates it (`(s: { input: Order }) => ...`); pipes, declared functions and annotated lambdas are checked against the item.
- `resume(snapshot, { rerun: [path] })` (new `RunOptions.rerun`, ignored by `run`): runs the given paths again, with everything below them, although the snapshot holds them. An unknown path is a `TypeError`.

- Manual snapshot version: `pipe(name, { version })` and `pipe.sync(name, { version })` (and `"version"` at the root of a JSON spec) replace the structural hash in snapshots and in the check of `resume`: the same version resumes whatever changed in the steps, a different one is `EsteiraError` `"snapshot-mismatch"` with reason `"version"`. `toJSON()` writes it. Without it, nothing changes.
- `timeout: { ms, settle: true }` (also in JSON): the attempt still fails with `"timeout"` at once, but a retry starts only after the timed-out function settles, so attempts never overlap; without a retry the run rejects at once. `timeout: { ms }` is `timeout: ms`. Still refused in sync pipes.
- `RunOptions.around`: `next()` may be called once; a second call throws `TypeError` "esteira: around called next() twice" (it used to run the step again). Not calling `next()` stays allowed and is now documented: the hook short-circuits the node and its return value is the output. `ctx.trail` is now a read-only view of the live trail: `push`, `splice` and index assignment throw `TypeError` instead of corrupting snapshots and compensation.
- Integration hooks. `RunOptions.around(node, next)` wraps every attempt of every node (steps, parallel groups, nested pipes, strategies, whens) with `{ path, name, kind, pipe, runId, attempt }`, so a host can hold a context open (a transaction, a trace span) while the node runs; it must be synchronous in a sync pipe, and without it the run costs nothing extra. `RunOptions.retry: false` turns every retry of the run off. The `ctx` given to functions is now frozen. `esteira-otel` adds `otelTracing()`, whose `around` makes the node span the active span, so spans created inside a step nest in it.

- Safe expressions in JSON specs, with no `eval` and no dependencies: `when` and `strategy` accept, besides a `"$path"`, an expression tree (`{ "and": [{ "gt": ["$total", 100] }, "$user.vip"] }`) with `eq ne lt lte gt gte in and or not exists` and `{ "$literal": v }`. Evaluation is total (a missing path is `undefined`, ordering only between two numbers or two strings, strict deep `eq`), limited to 32 levels and 1000 nodes; a bad expression is a new `invalid_expr` issue with a pointer, and `toJSON` writes the tree as read. `esteira/spec` adds `parseExpr(text)` (`"$total > 100 && $user.vip"` to the tree; syntax errors are `EsteiraError` `"invalid-spec"` with the position) and the type `Expr`.
- `fromJSON` and `validateSpec` accept the policy of a node on the `when` itself (`{ "when": "$p", "run": node, "retry": ... }`), like the TypeScript form. The policy inside `run` is still accepted and is what `toJSON` writes. Policy on both, or next to the deprecated `then`, is an `invalid_policy` issue.

- **BREAKING:** the errors of the library are one class, `EsteiraError`, discriminated by `code` with `details` typed
  by code. It replaces `StepTimeout` (`"timeout"`: `path`, `timeout`), `UnmatchedCase` (`"unmatched-case"`: `path`,
  `key`), `SyncViolation` (`"sync-violation"`: `path`, `reason`; no longer a `TypeError`), `DeclarationError`
  (`"declaration"`: `code`, `pipe`, `path`), `InvalidSpec` (`"invalid-spec"`: `issues`, `pipe`) and
  `SnapshotMismatch` (`"snapshot-mismatch"`: `reason`, `expected?`, `actual?`, `path?`). Messages are unchanged;
  `name` is `"EsteiraError"`. `e instanceof EsteiraError && e.code === "timeout"` narrows `e.details`. Migrate
  `e instanceof StepTimeout` to that check and `e.path` to `e.details.path` (likewise for the others). Errors thrown
  by steps still rise unwrapped. `esteira-otel` reports a library failure as `EsteiraError:<code>`.
- **BREAKING:** `monitor`, `renderTree` and `toMermaid` moved to `esteira/observe` (with the types `RunView`,
  `MonitorNode` and `Description`).
- **BREAKING:** `systemClock` is no longer exported (it is the default clock; `RunOptions.clock` still accepts any
  object with `now()` and `sleep(ms, signal?)`). The JSON spec types other than `PipeSpec`, `Registry` and
  `SpecIssue` left the public API, as did `AnyPipe`, `UntypedPipe`, `Clock`, `Codec`, `Mode`, `NodeKind`,
  `NodeStatus`, `TrailEntry`, `Redact`, `RetryOptions`, `StepOptions`, `SnapshotData`, `Replacement`,
  `SyncValue`, `FailurePhase`, `DeclarationCode`, `SnapshotMismatchReason`, `Monitor`, `MonitorOptions`,
  `RunStatus` and `RunSummary`: they stay reachable from the exported types (`FailureInfo["phase"]`,
  `RunOptions<P>["clock"]`, `ReturnType<typeof monitor>`, ...).
- New entry `esteira/spec`: `validateSpec(spec, registry)` lists every issue of a spec without building it, with the
  types `PipeSpec`, `Registry` and `SpecIssue`. `pipe.fromJSON` and `pipe.toJSON()` stay where they were.
- The root entry exports exactly four values (`pipe`, `codec`, `failureOf`, `EsteiraError`) and twelve types; the
  published declarations no longer carry internal modules (`stripInternal`). Every public export, every
  `RunOptions` option and every key of a node literal has TSDoc, so the editor hover documents it.
- Conditional: `{ when, run, ...policy }` is the canonical form, a `{ run, ...policy }` with a predicate. `s` and
  `ctx` are inferred in `when` and `run`, the policy keys apply to `run`, and the output stays `T | undefined`. Unlike
  `{ when, then }`, it is not a thenable, so `await` or `Promise.resolve` on a node calls nothing. `run` and
  `then` together are a type error and an `EsteiraError` with code `"declaration"` (`details.code` `"invalid-node"`).
- **Deprecated:** `{ when, then }` (marked `@deprecated` in the types). It is still accepted and compiles to the same
  node as `{ when, run }` with the same target (same path, `describe()`, events and snapshot `version`), so snapshots
  taken before keep resuming. Migrate `{ when, then: fn }` to `{ when, run: fn }` and
  `{ when, then: { run, ...policy } }` to `{ when, run, ...policy }`.
- JSON: a `when` node is `{ "when": "$path", "run": node }`; `"then"` is still read (deprecated). `toJSON()` writes
  `"run"`, except for a node read from a spec written with `"then"`, which is written back with `"then"` so that the
  spec round-trips.

## 0.1.0 (unreleased)

### Declaration and types (part 1)

- `pipe<Entry, Output, Parent>(name)(stage1, ..., stage12)` and `pipe.sync(...)`: a pipe of named steps, one argument
  per stage. A stage is a record with exactly one key (the step name, also its key in the state) or
  `{ parallel: { ...branches }, concurrency? }`. Nodes are object literals: a function `(s, ctx)`, a pipe whose entry
  accepts the whole state, `{ pipe, from? }`, `{ run, retry?, timeout?, capture?, encode?, decode?, codec?, snapshot? }`,
  `{ when, then }` and `{ strategy, cases, otherwise? }`. Typed overloads go up to 12 stages (nest pipes above that);
  at runtime any number of stages is accepted.
- The state `s` is inferred in inline lambdas, with the awaited output of every earlier step; `ctx.parent` has the
  type of the third generic; a strategy must cover the union its selector returns (`otherwise` is required over an
  open `string`); `when` adds `T | undefined`.
- Errors at compile time: reading a step that has not run, a repeated or malformed name (`input` and `parallel` are
  reserved), a stage with zero or several keys, a non-exhaustive strategy, a Promise, timeout, retry delay or
  concurrency in a sync pipe, an async pipe mounted in a sync one, a mounted pipe whose parent does not match, a
  `from` returning the wrong entry, a codec that does not match the step output, and a last stage whose output is
  not the declared `Output` (reported on that stage's line). `run` requires `parent` when the pipe declares one.
- `codec(encode, decode)`: pairs the snapshot codec of a step and infers `decode`. Inline `encode`/`decode` need
  annotated parameters.
- Types: `StateOf`, `StateAt`, `StepsOf`, `PathsOf` (nested paths included), `Snapshot` (discriminated by `at`, with
  encoded values and without `snapshot: false` steps), `RunOptions` (`replace` typed by path), `PipeEvent`,
  `Context`, and the JSON spec, registry and `SnapshotData` types.
- `describe()`: the static tree (name, kind, path, mode, nested pipe name, strategy cases, policy) without running
  anything. Paths by name: `user`, `(profile+orders)`, `profile/raw`, `payment:card/auth`.
- `DeclarationError` (`code`, `pipe`, `path`), thrown where a malformed pipe is declared.
- `run`, `runFrom`, `resume`, `toJSON` and `pipe.fromJSON` delegate to implementations installed by the other parts.

### Execution (part 2)

- Async and sync executors over the compiled tree: accumulated state, nested pipes with `ctx.parent`, strategy,
  `when`, parallel branches with sibling cancellation and a concurrency limit (I/O concurrency on one thread).
- Retry (`times` counts the extra attempts) and timeout, both over an injectable clock; `systemClock` is the default.
- Sync mode runs without Promises: retry is immediate, branches run in declaration order, the signal is checked
  between nodes, and a Promise returned at runtime throws `SyncViolation`.
- Errors rise unwrapped. `failureOf(error)` reports the pipe, path, attempt and phase; `StepTimeout` and
  `UnmatchedCase` are the errors the executors throw themselves.
- Internal hooks for the other parts: event sink, `runFrom`, node replacement by path, gate, restored outputs,
  preserved strategy choices and the checkpoint.

### Observation and testing (part 3)

- Events (`run:start`, `run:end`, `node:start`, `node:retry`, `node:choice`, `node:end`) delivered to
  `observers`. No event carries a value unless the run sets `capture`; captured values go through `redact`, and a
  step can opt out with `capture: false`. An observer that throws does not break the run.
- `monitor()`: an in-memory observer with `runs()`, `get(runId)` (the tree with status, chosen case, attempts,
  duration, captured values and the failing node), `current(runId)` and `subscribe(fn)`.
- `renderTree(description, run?)`: the tree as text, with the state of a run when given.
- `esteira/testing`: `walker` (step through a pipe), `manualClock`, `deferred` and `recordEvents`; plain data, no
  matchers, usable from bun:test, vitest and jest. `pipe.runFrom(path, state)` and `run(input, { replace })` are
  typed by path.

## 0.2.0 (unreleased)

- Snapshots: `onSnapshot` is awaited after each completed step (at least once; steps with effects must be
  idempotent), per-step `encode`/`decode`/`codec`, and `snapshot: false`. Snapshots hold values in the clear.
- `pipe.resume(snapshot)`: skips completed nodes, keeps the chosen strategy case and completed parallel branches.
  `SnapshotMismatch` when the structure changed; the `version` is a hash of the structure, so a changed function
  body is not detected.
- `toMermaid(description, run?)`: the diagram, with status when a run is given.

## 0.3.0 (unreleased)

- Definition by JSON: `pipe.fromJSON(spec, registry)` with load-time validation (`InvalidSpec` with located
  `issues`), `$paths` and templates (`$literal`), and `toJSON()` with opaque nodes. A pipe from JSON has no
  static types.

## Later

- `esteira-otel` (`packages/otel`, private): `otelObserver(tracer?)`, one span per node with an explicit parent;
  never exports input or output values, only the error name.
