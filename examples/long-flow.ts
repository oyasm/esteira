/**
 * A long flow: 24 stages, more than the 12 one call takes, declared as pipe(name)(...12) and continued with
 * .pipe(...12). The chained pipe is the pipe of all 24 stages: it draws, runs, and resumes from a snapshot
 * like any other. The run fails at "carrier" the first time, its snapshot goes through JSON, and the resume
 * runs only from there.
 *
 *   bun examples/long-flow.ts
 */
import { pipe, type Snapshot } from "../src/index";
import { monitor, renderTree } from "../src/observe";

let carrierDown = true;

const intake = pipe<{ sku: string; qty: number; zip: string }>("fulfillment")(
	{ order: (s) => `ord-${s.input.sku}` },
	{ customer: () => "carla" },
	{ sku: (s) => s.input.sku.toUpperCase() },
	{ qty: (s) => s.input.qty },
	{ price: () => 25 },
	{ subtotal: (s) => s.price * s.qty },
	{ discount: (s) => (s.qty >= 3 ? 5 : 0) },
	{ tax: (s) => Math.round((s.subtotal - s.discount) * 0.1) },
	{ total: (s) => s.subtotal - s.discount + s.tax },
	{ fraud: (s) => s.total > 1000 },
	{ approved: (s) => !s.fraud },
	{ reserved: (s) => `${s.qty}x ${s.sku}` },
);

const fulfillment = intake.pipe(
	{ warehouse: (s) => (s.input.zip.startsWith("0") ? "SP-1" : "RJ-2") },
	{ picked: (s) => `${s.reserved} @ ${s.warehouse}` },
	{ packed: (s) => `box(${s.picked})` },
	{ weight: (s) => s.qty * 0.4 },
	{
		carrier: (s) => {
			if (carrierDown) throw new Error("the carrier API is down");
			return s.weight > 1 ? "truck" : "bike";
		},
	},
	{ label: (s) => `${s.carrier}:${s.order}` },
	{ tracking: (s) => `TRK-${s.label.length}` },
	{ invoice: (s) => `INV-${s.total}` },
	{ charged: (s) => s.approved && s.total > 0 },
	{ shipped: (s) => s.charged },
	{ notified: (s) => `${s.customer}: ${s.tracking}` },
	{ done: (s) => ({ order: s.order, tracking: s.tracking, total: s.total }) },
);

const watch = monitor();
const input = { sku: "mug", qty: 3, zip: "01000" };

console.log(
	`== ${fulfillment.describe().children.length} stages (${intake.describe().children.length} in the prefix) ==`,
);
let last: Snapshot<typeof fulfillment> | undefined;
try {
	await fulfillment.run(input, {
		runId: "long-1",
		observers: [watch],
		onSnapshot: (snapshot) => {
			last = snapshot;
		},
	});
} catch (error) {
	console.log(renderTree(fulfillment.describe(), watch.get("long-1")));
	console.log(`failed with: ${String(error)}`);
}
if (!last) throw new Error("no snapshot was taken");

const stored = JSON.parse(JSON.stringify(last)) as Snapshot<typeof fulfillment>;
console.log(`\n== resume from "${stored.at}" ==`);
carrierDown = false;
const result = await fulfillment.resume(stored, { observers: [watch] });
console.log(renderTree(fulfillment.describe(), watch.get(stored.runId)));
console.log(`result: ${JSON.stringify(result)}`);
