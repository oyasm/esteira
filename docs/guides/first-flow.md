# Your first flow

This guide builds one flow from nothing: declare it, run it, watch it, make it fail on purpose and resume it. Every snippet runs against the current API. Esteira is private for now, so install it by path first (see the [README](../../README.md#install)).

## 1. Declare

A pipe is a list of named stages. Each stage is an object with **one key**: the key is the name of the step, and what the function returns becomes `s.<name>` for every later stage. The two type parameters are the entry (`s.input`) and the output.

```ts
import { pipe } from "@esteira/core";

type Order = { id: string; amount: number };
type Receipt = { chargeId: string };

const charge = async (order: Order) => ({ id: `ch_${order.id}` });

const flow = pipe<Order, Receipt>("orders")(
	{
		validate: (s) => {
			if (s.input.amount <= 0) throw new RangeError("amount must be positive");
			return s.input;
		},
	},
	{
		charge: {
			run: (s) => charge(s.validate), // s.validate is the Order the first step returned
			retry: { times: 1, delay: 200 },
			timeout: 2_000,
		},
	},
	{ receipt: (s) => ({ chargeId: s.charge.id }) },
);
```

Reading a step that has not run yet (`s.receipt` inside `charge`) is a type error. A bare function is a step; `{ run, retry, timeout, ... }` is a step with a policy. There are no helper functions such as `step()`: helpers called as functions would break the inference of `s`.

## 2. Run

```ts
const receipt = await flow.run({ id: "o1", amount: 10 }); // { chargeId: "ch_o1" }
```

`run` resolves the output of the last stage. If a step throws, `run` rejects with **that error, unwrapped**, so `instanceof` keeps working:

```ts
try {
	await flow.run({ id: "o2", amount: 0 });
} catch (error) {
	error instanceof RangeError; // true
}
```

## 3. Watch it

```ts
import { failureOf } from "@esteira/core";
import { monitor, renderTree } from "@esteira/core/observe";

const live = monitor();
try {
	await flow.run({ id: "o3", amount: 10 }, { runId: "r1", observers: [live] });
} catch (error) {
	console.log(failureOf(error)); // { pipe: "orders", path: "charge", attempt: 2, phase: "step", ... }
}
console.log(renderTree(flow.describe(), live.get("r1")));
```

Suppose `charge` is rejected by the card network. The tree shows what ran, what failed and after how many attempts:

```
orders  ✗ error 26ms Error: card declined
├─ validate  ✓ ok 6ms
├─ charge  retry=1 timeout=2000ms  ✗ error 16ms attempts=2 Error: card declined
└─ receipt  · pending
```

`flow.describe()` is the static tree and never runs anything; `monitor()` is an observer that keeps the state of the last runs in memory. More in [observability](observability.md).

## 4. Resume

Ask for snapshots and keep the last one. A snapshot is plain data: store it anywhere.

```ts
import type { Snapshot } from "@esteira/core";

let last: Snapshot<typeof flow> | undefined;
try {
	await flow.run(order, { runId: "r1", onSnapshot: (snapshot) => { last = snapshot; } });
} catch {
	await save("r1", JSON.stringify(last));
}

// later, maybe in another process
const snapshot = JSON.parse(await load("r1")) as Snapshot<typeof flow>;
const receipt = await flow.resume(snapshot); // validate is restored, not run again; charge runs again
```

Steps that finished are restored from the snapshot; the rest runs. Steps run **at least once**: if the process dies between a step's effect and its snapshot, that step runs again, so give the outside world an idempotency key: `${ctx.runId}:${ctx.path}` does not change across a resume. Snapshots hold outputs in clear text; see [SECURITY.md](../../SECURITY.md).

## 5. Grow it

The same declaration takes the other nodes as object literals:

```ts
{ prices: { map: (s) => s.input.items, run: (s: { input: Item }) => priceOf(s.input), concurrency: 4 } } // a list
{ discount: { when: (s) => s.user.vip, run: (s) => s.total * 0.1 } } // s.discount: number | undefined
{ payment: { strategy: (s) => s.input.method, cases: { pix: payPix, card: payCard } } } // exhaustive over the key
{ parallel: { user: loadUser, stock: loadStock }, concurrency: 2 } // I/O concurrency
{ approval: { wait: { validate: parseDecision } } } // stop until somebody answers
{ charge: { run: chargeCard, undo: (c: Charge) => refund(c) } } // compensate if a later step fails
```

Where to go next:

- a person must approve a step: [human approval](human-approval.md);
- steps with side effects that must be rolled back: [saga](saga.md);
- keep runs across restarts: [durable ports](durable-ports.md);
- flows as data and a block editor: [JSON and the editor](json-and-editor.md);
- tests without real waits: [testing](testing.md).
