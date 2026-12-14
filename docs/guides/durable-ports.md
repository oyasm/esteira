# Durable runs and ports: implementing a RunStore

`@esteira/core/durable` keeps runs across processes, but ships no database, queue or timer. You implement a few small interfaces (ports) over what you already run, and the engine works over them. This guide shows the contract and a store you can start from.

Everything that crosses a port is JSON data, and every method is async.

```ts
import { createEngine } from "@esteira/core/durable";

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
- **Sleeps:** a `sleep` node becomes a `"wake"` job at the time it wakes up; when it is due, `engine.fire(job)` resumes the run with no signal, so the sleeps that are due complete and the other waits suspend again with their tokens. A scheduler that keeps jobs across restarts makes a sleep of days survive a deploy.
- **Long polling:** `retry.until` polls inside one claim of the run. A poll that waits hours should not hold a worker: give it a few attempts, and when it fails with `EsteiraError` `"unmet"` the run ends `"error"` with its snapshot; schedule a `"retry"` job for later (`scheduler.schedule({ runId, reason: "retry", at })`), and `engine.fire` resumes the run from that step, which polls again.
- **Events:** each turn appends its events to the `EventStore` after each successful write (errors as `{ name, code?, message }`, without the description of `run:start`); `engine.history(runId, after?)` reads them. Inputs and outputs are recorded only with `createEngine({ capture })`, after its `redact`, exactly as an observer would see them.
- A sync pipe runs too; it cannot await a store, so its run is written once, at the end.

## Implementing a RunStore

A `RunStore` has five methods. The whole safety of the engine rests on two of them being atomic.

| Method | Contract |
| --- | --- |
| `create(record)` | Insert a run with revision 0, unless a run with that `runId`, or with that `idempotencyKey`, exists: then write nothing and return `{ created: false, record: existing }`. Atomic. |
| `get(runId)` | The record, or `undefined`. |
| `update(record, expectedRevision)` | Compare-and-set. `record.revision` is `expectedRevision + 1`. Write it only if the stored run still has `expectedRevision`; otherwise resolve `false` and write nothing. This is the lease: of two workers that loaded the same revision, only one write wins. |
| `findWait(token)` | The run with status `"suspended"` whose `waits` include the token. |
| `list({ pipe?, status?, cursor?, limit? })` | A page of runs in creation order, with an opaque `cursor` while more remain. |

Treat records as plain JSON and keep copies in and out, so the engine never shares a reference with the store. In SQL, `create` is an `INSERT` guarded by unique constraints on `runId` and `idempotencyKey` (read the winner back when it conflicts), and `update` is `UPDATE ... SET ... WHERE run_id = ? AND revision = ?` where the affected row count tells you whether you won. `findWait` wants an index over the wait tokens.

A starting point, with a `Map` (one process only; it shows the shape, not durability):

```ts
import type { RunRecord, RunStore } from "@esteira/core/durable";

type RunQuery = Parameters<RunStore["list"]>[0];
type RunPage = Awaited<ReturnType<RunStore["list"]>>;

class MapStore implements RunStore {
	#runs = new Map<string, RunRecord>();

	async create(record: RunRecord) {
		const existing =
			this.#runs.get(record.runId) ??
			[...this.#runs.values()].find(
				(r) => record.idempotencyKey !== undefined && r.idempotencyKey === record.idempotencyKey,
			);
		if (existing) return { created: false, record: structuredClone(existing) };
		this.#runs.set(record.runId, structuredClone(record));
		return { created: true, record: structuredClone(record) };
	}

	async get(runId: string) {
		const run = this.#runs.get(runId);
		return run && structuredClone(run);
	}

	async update(record: RunRecord, expectedRevision: number) {
		if (this.#runs.get(record.runId)?.revision !== expectedRevision) return false;
		this.#runs.set(record.runId, structuredClone(record));
		return true;
	}

	async findWait(token: string) {
		const run = [...this.#runs.values()].find(
			(r) => r.status === "suspended" && r.waits.some((w) => w.token === token),
		);
		return run && structuredClone(run);
	}

	async list(query: RunQuery): Promise<RunPage> {
		const matching = [...this.#runs.values()].filter(
			(r) =>
				(query.pipe === undefined || r.pipe === query.pipe) &&
				(query.status === undefined || r.status === query.status),
		);
		const from = query.cursor === undefined ? 0 : Number(query.cursor);
		const size = query.limit ?? 50;
		const runs = matching.slice(from, from + size).map((r) => structuredClone(r));
		return from + size < matching.length ? { runs, cursor: String(from + size) } : { runs };
	}
}
```

`RunQuery` and `RunPage` are not exported by name; the two aliases above reach them from `RunStore`.


## Check it with the contract

`@esteira/core/testing` has the cases a store must pass (`runStoreContract`; `eventStoreContract` and `schedulerContract` do the same for the other ports): create and get, the idempotency key, compare-and-set under two concurrent updates (exactly one wins), `findWait`, pagination and defensive copies.

```ts
import { describe, expect, test } from "bun:test";
import { runStoreContract } from "@esteira/core/testing";

runStoreContract(() => new MapStore(), { describe, test, expect }); // one fresh, empty store per case
```

With vitest (globals) or jest the second argument can be omitted. For a real database, `make` must return an empty store each time (a fresh schema or a truncated table).

## Encrypting what a store keeps

A record holds the snapshot, the input and the output in clear text. To encrypt them, wrap your store: seal those three fields on the way in and open them on the way out, and leave in clear what the store itself reads (`runId`, `pipe`, `version`, `status`, `waits`, `revision`, `idempotencyKey`): `findWait`, `list` and compare-and-set need them. A sketch, with `seal` and `open` over whatever you use (AES-GCM, a KMS):

```ts
import type { RunRecord, RunStore } from "@esteira/core/durable";

interface Sealer {
	seal(value: unknown): unknown; // JSON data in, JSON data out (for example { iv, data })
	open(sealed: unknown): unknown;
}

function sealedStore(inner: RunStore, { seal, open }: Sealer): RunStore {
	const lock = (r: RunRecord): RunRecord => ({
		...r,
		input: seal(r.input),
		snapshot: r.snapshot === undefined ? undefined : (seal(r.snapshot) as never),
		output: r.output === undefined ? undefined : seal(r.output),
	});
	const unlock = (r: RunRecord): RunRecord => ({
		...r,
		input: open(r.input),
		snapshot: r.snapshot === undefined ? undefined : (open(r.snapshot) as never),
		output: r.output === undefined ? undefined : open(r.output),
	});
	return {
		async create(record) {
			const made = await inner.create(lock(record));
			return { ...made, record: unlock(made.record) };
		},
		async get(runId) {
			const r = await inner.get(runId);
			return r && unlock(r);
		},
		update: (record, expected) => inner.update(lock(record), expected),
		async findWait(token) {
			const r = await inner.findWait(token);
			return r && unlock(r);
		},
		async list(query) {
			const page = await inner.list(query);
			return { ...page, runs: page.runs.map(unlock) };
		},
	};
}
```

Run `runStoreContract(() => sealedStore(new MapStore(), sealer), api)` over it: the wrapper must pass the same cases. `error.message` and `waits[].data` stay in clear: keep secrets out of them.

The EventStore holds what the engine captured. Keep `capture` off, or set `redact` so nothing sensitive reaches it: what is stored is what an observer sees.

## The other ports

- **EventStore:** `append(runId, events)` adds to the end of a run's history and `read(runId, after?)` skips the first `after`. Order per run is all it needs. `eventStoreContract(() => new MyEvents(), api)` checks it: order, `after`, isolation between runs, copies, and concurrent appends that lose nothing and keep each batch contiguous. Events are plain data; inputs and outputs are in them only when the engine has `capture`, after its `redact`.
- **Scheduler:** `schedule(job)` keeps a job until it is due and resolves its id, `cancel(id)` drops it (an unknown id is not an error). When a job is due, your code calls `engine.fire(job)`; delivery may be late or twice, and a job that no longer applies is a no-op. `schedulerContract(() => manualScheduler(), api)` checks the due and cancel rules for a scheduler that can say what is due.
- **Trigger:** `engine.connect(trigger)` wires a source of runs (a queue, a webhook, a cron) to `engine.start`; pass the idempotency key of the message so a redelivery gives the same run.
- **Transport:** `engine.handle(command)` and `engine.subscribe(filter, onEvent)` are the server side; `@esteira/http` serves them over HTTP and SSE (`fetchHandler`) and gives the client side (`httpTransport`). It has no authentication: put yours in front.

## Deploying a new version

A run that is suspended or failed keeps the snapshot of the pipe that ran it. When a deploy changes the structure of that pipe (or its manual `version`), the new code cannot resume the old snapshot as it is. There are two ways to carry such runs across a deploy, and they combine.

- **Draining:** give the engine the old version next to the new one, current first: `createEngine({ pipes: { checkout: [checkoutV2, checkoutV1] }, store })`. New runs start in v2; a stored run goes on with the version of its snapshot while that version is in the list, so old runs end on the old code. Drop v1 from the list once `list({ pipe: "checkout", status })` shows no run left with its `version`. Every version in a list must be of the same pipe name, with distinct versions.
- **Migration:** give the new version `migrate` (TypeScript only), keyed by the version old snapshots have (a manual `version`, or the hash `"1:…"` that `RunRecord.version` shows): `pipe("checkout", { version: "2", migrate: { "1": (s) => ({ ...s, version: "2", state: rename(s.state) }) } })`. When the engine has no exact version for a run, the current one migrates its snapshot and resumes it. The exact version always wins, so a list may hold both.

Whichever pipe goes on with the run is written to `RunRecord.version` when the run is claimed. A run that no version can resume is refused before it is claimed: `signal`, `retry` and `cancel` reject with `EsteiraError` `"snapshot-mismatch"` (`failureOf` phase `"snapshot"`) and nothing is written, so the run stays as it was until you deploy a version or a migration that takes it. `engine.fire` resolves such a run as it is instead of rejecting, so a scheduler goes on to its other due jobs.

A migration may rename or move a wait. `signal` looks the wait up in the migrated snapshot, so `signal({ runId, path })` with the new path and `signal({ token })` reach it; the old path (the one in `RunRecord.waits`) reaches it too while the migrated snapshot keeps its token. A path or token the migrated snapshot does not wait on is refused (`"snapshot-mismatch"` with reason `"signal"`) and nothing is written. Signal by token when you can: it is the one key a migration usually leaves alone.

## What to expect

- A step runs at least once. If the process dies after the effect and before the checkpoint, a retry runs it again: use `${ctx.runId}:${ctx.path}` as the idempotency key towards the outside.
- There is no deterministic replay: a resumed run does not re-execute the finished steps to rebuild state; it restores their outputs from the snapshot. Changing the structure of a pipe while runs are in flight is a `"snapshot-mismatch"` unless you pin `version`, keep the old version in the engine or migrate (see [Deploying a new version](#deploying-a-new-version)).
- Snapshots (and so records) hold step outputs in clear text. Use `encode` or `snapshot: false` on sensitive steps; see [SECURITY.md](../../SECURITY.md).
- The engine has no server of its own; run it in as many processes as you like over the same store.
