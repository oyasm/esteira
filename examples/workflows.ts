/**
 * A gallery of example workflows, each run and drawn: the tree as text (renderTree) and the diagram
 * (toMermaid), written to .tmp/workflows.html.
 *
 *   bun examples/workflows.ts            # prints the trees and writes .tmp/workflows.html
 */
import { failureOf, pipe } from "../src/index";
import {
	type Description,
	monitor,
	type RunView,
	renderTree,
	toMermaid,
} from "../src/observe";

const wait = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------- 1. onboarding: parallel checks, a strategy on the risk, a conditional step ----------

interface Applicant {
	name: string;
	document: string;
	income: number;
}
type Risk = "low" | "medium" | "high";
interface Decision {
	approved: boolean;
	by: string;
}

const manualReview = pipe<{ name: string; score: number }, Decision>(
	"manualReview",
)(
	{
		assign: async (s) => {
			await wait(20);
			return s.input.score > 500 ? "senior-analyst" : "analyst";
		},
	},
	{
		decide: async (s): Promise<Decision> => {
			await wait(30);
			return { approved: s.input.score >= 450, by: s.assign };
		},
	},
);

const onboarding = pipe<Applicant, { account: string | undefined }>(
	"onboarding",
)(
	{
		validate: (s) => {
			if (s.input.document.length !== 11) throw new Error("invalid document");
			return { document: s.input.document };
		},
	},
	{
		parallel: {
			identity: async (s) => {
				await wait(40);
				return { match: s.validate.document.startsWith("1") };
			},
			sanctions: async () => {
				await wait(25);
				return { listed: false };
			},
			credit: async (s) => {
				await wait(35);
				return { score: Math.min(900, Math.round(s.input.income / 10)) };
			},
		},
		concurrency: 2,
	},
	{
		risk: (s): Risk =>
			s.sanctions.listed || !s.identity.match
				? "high"
				: s.credit.score >= 600
					? "low"
					: "medium",
	},
	{
		decision: {
			strategy: (s) => s.risk,
			cases: {
				low: (): Decision => ({ approved: true, by: "auto" }),
				medium: {
					pipe: manualReview,
					from: (s) => ({ name: s.input.name, score: s.credit.score }),
				},
				high: (): Decision => ({ approved: false, by: "auto" }),
			},
		},
	},
	{
		account: {
			when: (s) => s.decision.approved,
			run: async (s) => {
				await wait(15);
				return `acc-${s.validate.document.slice(-4)}`;
			},
		},
	},
	{ result: (s) => ({ account: s.account }) },
);

// ---------- 2. order: retry on a flaky payment, a nested shipping pipe with a timeout ----------

interface Order {
	id: string;
	items: number;
	express: boolean;
}

let paymentAttempts = 0;
let carrierDelay = 10;

const shipping = pipe<{ id: string; express: boolean }, { tracking: string }>(
	"shipping",
)(
	{
		label: async (s) => {
			await wait(15);
			return `label-${s.input.id}`;
		},
	},
	{
		carrier: {
			run: async (s) => {
				await wait(carrierDelay);
				return { tracking: (s.input.express ? "EXP-" : "STD-") + s.label };
			},
			timeout: 80,
		},
	},
);

const order = pipe<Order, { order: string; tracking: string }>("order")(
	{
		stock: async (s) => {
			await wait(20);
			return { reserved: s.input.items };
		},
	},
	{
		payment: {
			run: async (s) => {
				paymentAttempts++;
				await wait(15);
				if (paymentAttempts < 3) throw new Error("gateway unavailable");
				return { paid: s.stock.reserved * 25 };
			},
			retry: { times: 3, delay: 10 },
			timeout: 500,
		},
	},
	{
		parallel: {
			invoice: async (s) => {
				await wait(25);
				return `inv-${s.payment.paid}`;
			},
			shipment: {
				pipe: shipping,
				from: (s) => ({ id: s.input.id, express: s.input.express }),
			},
		},
	},
	{
		notify: async () => {
			await wait(10);
			return "sent";
		},
	},
	{ done: (s) => ({ order: s.input.id, tracking: s.shipment.tracking }) },
);

// ---------- 3. import: a sync pipe (no Promises), with a strategy on the format ----------

interface Row {
	name: string;
	amount: number;
}

const importFile = pipe.sync<
	{ format: "csv" | "json"; body: string },
	{ rows: number; total: number }
>("import")(
	{ size: (s) => s.input.body.length },
	{
		rows: {
			strategy: (s) => s.input.format,
			cases: {
				csv: (s): Row[] =>
					s.input.body
						.trim()
						.split("\n")
						.map((line) => {
							const [name = "", amount = "0"] = line.split(",");
							return { name, amount: Number(amount) };
						}),
				json: (s): Row[] => JSON.parse(s.input.body) as Row[],
			},
		},
	},
	{ valid: (s) => s.rows.filter((row) => row.name !== "" && row.amount > 0) },
	{
		rejected: {
			when: (s) => s.valid.length < s.rows.length,
			run: (s) => s.rows.length - s.valid.length,
		},
	},
	{
		summary: (s) => ({
			rows: s.valid.length,
			total: s.valid.reduce((sum, row) => sum + row.amount, 0),
		}),
	},
);

// ---------- 4. report: fan-out with a concurrency limit, then a conditional alert ----------

const source = (name: string, ms: number, value: number) => async () => {
	await wait(ms);
	return { name, value };
};

const report = pipe<
	{ day: string },
	{ day: string; total: number; alert: string | undefined }
>("report")(
	{
		parallel: {
			sales: source("sales", 40, 1200),
			refunds: source("refunds", 30, 310),
			chargebacks: source("chargebacks", 20, 95),
			fees: source("fees", 25, 48),
		},
		concurrency: 2,
	},
	{
		total: (s) =>
			s.sales.value - s.refunds.value - s.chargebacks.value - s.fees.value,
	},
	{
		alert: {
			when: (s) => s.refunds.value / s.sales.value > 0.2,
			run: async (s) => {
				await wait(10);
				return (
					"refund rate " +
					Math.round((s.refunds.value / s.sales.value) * 100) +
					"%"
				);
			},
		},
	},
	{ publish: (s) => ({ day: s.input.day, total: s.total, alert: s.alert }) },
);

// ---------- 5. quotes: parallel with settle, the cheapest of the carriers that answered ----------

let quoteDown = "slowship";
const quote = (carrier: string, ms: number, price: number) => async () => {
	await wait(ms);
	if (carrier === quoteDown) throw new Error(`${carrier} is down`);
	return { carrier, price };
};

const quotes = pipe<{ weight: number }, { carrier: string; price: number }>(
	"quotes",
)(
	{
		parallel: {
			fastpost: quote("fastpost", 20, 31),
			slowship: quote("slowship", 10, 18),
			cargo: quote("cargo", 30, 24),
		},
		settle: true,
	},
	{
		best: (s) => {
			const answered = [s.fastpost, s.slowship, s.cargo].flatMap((q) =>
				q.ok ? [q.value] : [],
			);
			const [first, ...rest] = answered;
			if (!first) throw new Error("no carrier answered");
			return rest.reduce((a, b) => (b.price < a.price ? b : a), first);
		},
	},
);

// ---------- 6. invoices: a map over the customers, each one a nested pipe ----------

let invoiceDown = "carol";
const invoice = pipe<{ name: string; hours: number }, string>("invoice")(
	{ amount: (s) => s.input.hours * 120 },
	{
		send: async (s) => {
			await wait(5);
			if (s.input.name === invoiceDown) throw new Error("mail server rejected");
			return `${s.input.name}: ${s.amount}`;
		},
	},
);

const billing = pipe<{ month: string }, { month: string; sent: number }>(
	"billing",
)(
	{
		customers: () => [
			{ name: "ana", hours: 10 },
			{ name: "bruno", hours: 4 },
			{ name: "carol", hours: 7 },
			{ name: "davi", hours: 2 },
		],
	},
	{
		invoices: {
			map: (s) => s.customers,
			run: invoice,
			concurrency: 2,
			settle: true,
		},
	},
	{
		report: (s) => ({
			month: s.input.month,
			sent: s.invoices.filter((sent) => sent.ok).length,
		}),
	},
);

// ---------- 7. refunds: a manager approval (wait) next to a fraud check, resumed with the answer ----------

const parseDecision = (raw: unknown): Decision => {
	const answer = raw as Partial<Decision> | null;
	if (typeof answer?.approved !== "boolean" || typeof answer.by !== "string")
		throw new TypeError("a decision is { approved, by }");
	return { approved: answer.approved, by: answer.by };
};

const refunds = pipe<{ order: string; amount: number }, string>("refunds")(
	{ order: (s) => ({ id: s.input.order, amount: s.input.amount }) },
	{
		parallel: {
			fraud: async (s) => {
				await wait(5);
				return s.order.amount > 1000 ? "review" : "clear";
			},
			approval: {
				wait: {
					data: (s) => ({ order: s.order.id, amount: s.order.amount }),
					validate: parseDecision,
					deadline: 24 * 60 * 60 * 1000,
				},
			},
		},
	},
	{
		refund: (s) =>
			s.approval.approved && s.fraud === "clear"
				? `refunded ${s.order.amount} (approved by ${s.approval.by})`
				: `refused by ${s.approval.by}`,
	},
);

// ---------- 8. booking: a saga, each step with its undo; a failed shipment refunds, then releases the seat ----------

type Hold = { seat: string };
type BookingCharge = { id: string; amount: number };
let carrierUp = false;
const undoLog: string[] = [];

const booking = pipe<{ trip: string; amount: number }, string>("booking")(
	{
		reserve: {
			run: async (s): Promise<Hold> => {
				await wait(3);
				return { seat: `${s.input.trip}-12A` };
			},
			undo: (hold: Hold) => {
				undoLog.push(`released ${hold.seat}`);
			},
		},
	},
	{
		charge: {
			run: async (s): Promise<BookingCharge> => {
				await wait(3);
				return { id: `ch-${s.reserve.seat}`, amount: s.input.amount };
			},
			// Undos run last completed first: the refund before the release.
			undo: async (paid: BookingCharge) => {
				await wait(2);
				undoLog.push(`refunded ${paid.amount} (${paid.id})`);
			},
		},
	},
	{
		ship: async (s) => {
			await wait(2);
			if (!carrierUp) throw new Error("no carrier for the ticket");
			return `ticket ${s.reserve.seat} sent, ${s.charge.amount} charged`;
		},
	},
);

// ---------- running and drawing ----------

interface Shot {
	workflow: string;
	about: string;
	scenario: string;
	description: Description;
	run: RunView | undefined;
	outcome: string;
}

const live = monitor();
const shots: Shot[] = [];

async function shoot(
	workflow: string,
	about: string,
	scenario: string,
	description: Description,
	run: (options: { runId: string; observers: [typeof live] }) => unknown,
): Promise<void> {
	const runId = `${workflow}:${scenario}`;
	let outcome: string;
	try {
		// A sync pipe returns the value itself; awaiting it is harmless.
		outcome = `output: ${JSON.stringify(await run({ runId, observers: [live] }))}`;
	} catch (error) {
		outcome = `failed: ${String(error)}`;
	}
	shots.push({
		workflow,
		about,
		scenario,
		description,
		run: live.get(runId),
		outcome,
	});
}

const onboardingAbout =
	"Three checks in parallel (two at a time), a strategy on the risk level (the medium case is a nested pipe), and an account created only when approved.";
await shoot(
	"onboarding",
	onboardingAbout,
	"low risk, approved automatically",
	onboarding.describe(),
	(o) =>
		onboarding.run({ name: "Ana", document: "12345678901", income: 8000 }, o),
);
await shoot(
	"onboarding",
	onboardingAbout,
	"medium risk, manual review",
	onboarding.describe(),
	(o) =>
		onboarding.run({ name: "Bruno", document: "12345678902", income: 5200 }, o),
);
await shoot(
	"onboarding",
	onboardingAbout,
	"high risk, rejected (account skipped)",
	onboarding.describe(),
	(o) =>
		onboarding.run({ name: "Caio", document: "92345678903", income: 9000 }, o),
);

const orderAbout =
	"A payment with retry (the gateway fails twice, then answers), invoice and shipment in parallel, and a nested shipping pipe whose carrier call has a timeout.";
paymentAttempts = 0;
carrierDelay = 10;
await shoot(
	"order",
	orderAbout,
	"payment succeeds on the third attempt",
	order.describe(),
	(o) => order.run({ id: "o-1", items: 3, express: true }, o),
);
paymentAttempts = 5;
carrierDelay = 400;
await shoot(
	"order",
	orderAbout,
	"carrier times out: notify and done never run",
	order.describe(),
	(o) => order.run({ id: "o-2", items: 1, express: false }, o),
);

const importAbout =
	"A sync pipe: run returns the value directly, no Promise. A strategy picks the parser by format and a conditional step counts rejected rows.";
await shoot(
	"import",
	importAbout,
	"csv with one invalid row",
	importFile.describe(),
	(o) =>
		importFile.run({ format: "csv", body: "ana,10\nbruno,0\ncaio,32\n" }, o),
);
await shoot(
	"import",
	importAbout,
	"json, all rows valid",
	importFile.describe(),
	(o) =>
		importFile.run({ format: "json", body: '[{"name":"dora","amount":7}]' }, o),
);

const reportAbout =
	"Four sources fetched in parallel with a limit of two at a time, a total, and an alert step that only runs when the refund rate is high.";
await shoot(
	"report",
	reportAbout,
	"refund rate above 20%: alert runs",
	report.describe(),
	(o) => report.run({ day: "2026-11-30" }, o),
);

const quotesAbout =
	"Three carriers quoted in parallel with settle: a carrier that fails does not cancel the others, its branch ends error and enters the state as { ok: false, error }; the cheapest answer wins.";
await shoot(
	"quotes",
	quotesAbout,
	"one carrier down, the others still quote",
	quotes.describe(),
	(o) => quotes.run({ weight: 2 }, o),
);
quoteDown = "";
await shoot(
	"quotes",
	quotesAbout,
	"every carrier answers",
	quotes.describe(),
	(o) => quotes.run({ weight: 2 }, o),
);

const billingAbout =
	"A map over the customers, two at a time, each running the invoice pipe at invoices/~i; with settle, a customer whose mail fails does not stop the others. The tree counts the items and lists the ones that did not end well.";
await shoot(
	"billing",
	billingAbout,
	"one invoice fails, the others are sent",
	billing.describe(),
	(o) => billing.run({ month: "2026-11" }, o),
);
invoiceDown = "";
await shoot(
	"billing",
	billingAbout,
	"every invoice is sent",
	billing.describe(),
	(o) => billing.run({ month: "2026-11" }, o),
);

const refundsAbout =
	"A wait for a manager next to a fraud check: without an answer the wait ends suspended, the fraud check still runs, and start() hands back the snapshot and the waits instead of throwing; resume answers the wait by its token.";
let parked: Awaited<ReturnType<typeof refunds.start>> | undefined;
await shoot(
	"refunds",
	refundsAbout,
	"waiting for the manager: the run suspends",
	refunds.describe(),
	async (o) => {
		parked = await refunds.start({ order: "r-7", amount: 120 }, o);
		return parked.status === "suspended"
			? { status: parked.status, waits: parked.waits.map((w) => w.data) }
			: parked;
	},
);
await shoot(
	"refunds",
	refundsAbout,
	"the manager approves: resume with the signal",
	refunds.describe(),
	(o) => {
		if (parked?.status !== "suspended")
			throw new Error("expected a suspension");
		const [waiting] = parked.waits;
		return refunds.resume(
			JSON.parse(JSON.stringify(parked.snapshot)) as typeof parked.snapshot,
			// The runId of the shot (each shot is its own view in the monitor) replaces the snapshot's.
			{
				...o,
				signals: { [waiting?.token ?? ""]: { approved: true, by: "ana" } },
			},
		);
	},
);

const bookingAbout =
	"A saga: hold a seat, charge the card, send the ticket. Each step that changes the world has an undo; when the shipment fails, the run refunds the charge, then releases the seat (last completed first), and still rejects with the original error.";
await shoot(
	"booking",
	bookingAbout,
	"the shipment fails: refund, then release",
	booking.describe(),
	async (o) => {
		undoLog.length = 0;
		try {
			return await booking.run({ trip: "lis-opo", amount: 120 }, o);
		} catch (error) {
			return {
				error: String(error),
				undone: [...undoLog],
				failedUndos: failureOf(error)?.compensation?.length ?? 0,
			};
		}
	},
);
carrierUp = true;
await shoot(
	"booking",
	bookingAbout,
	"the ticket is sent: nothing to undo",
	booking.describe(),
	(o) => booking.run({ trip: "lis-opo", amount: 120 }, o),
);

// ---------- output ----------

for (const shot of shots) {
	console.log(`\n== ${shot.workflow}: ${shot.scenario} ==`);
	console.log(renderTree(shot.description, shot.run));
	console.log(shot.outcome);
}

const escapeHtml = (text: string) =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const workflows = [...new Set(shots.map((shot) => shot.workflow))];
const sections = workflows
	.map((name) => {
		const mine = shots.filter((shot) => shot.workflow === name);
		const first = mine[0];
		if (!first) return "";
		const runs = mine
			.map(
				(shot) =>
					"<article><h3>" +
					escapeHtml(shot.scenario) +
					'</h3><p class="outcome">' +
					escapeHtml(shot.outcome) +
					'</p><div class="pair"><pre class="mermaid">' +
					escapeHtml(toMermaid(shot.description, shot.run)) +
					'</pre><pre class="tree">' +
					escapeHtml(renderTree(shot.description, shot.run)) +
					"</pre></div></article>",
			)
			.join("\n");
		return (
			'<section id="' +
			name +
			'"><h2>' +
			escapeHtml(name) +
			"</h2><p>" +
			escapeHtml(first.about) +
			'</p><details><summary>Declared structure, before any run</summary><div class="pair"><pre class="mermaid">' +
			escapeHtml(toMermaid(first.description)) +
			'</pre><pre class="tree">' +
			escapeHtml(renderTree(first.description)) +
			"</pre></div></details>" +
			runs +
			"</section>"
		);
	})
	.join("\n");

const html =
	'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
	"<title>Esteira workflows</title><style>" +
	":root{color-scheme:light dark;--bg:#fafafa;--fg:#1c1c1e;--muted:#6b6b70;--card:#fff;--line:#e3e3e6}" +
	"@media(prefers-color-scheme:dark){:root{--bg:#131316;--fg:#ececf0;--muted:#9a9aa2;--card:#1c1c21;--line:#2c2c33}}" +
	"body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}" +
	"header,main{max-width:1280px;margin:0 auto;padding:24px}header h1{margin:0 0 4px;font-size:26px}" +
	"nav a{margin-right:14px;color:inherit}section{margin-bottom:48px}h2{font-size:21px;border-bottom:1px solid var(--line);padding-bottom:6px}" +
	"article,details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:14px 0}" +
	"h3{margin:0 0 4px;font-size:16px}.outcome{margin:0 0 12px;color:var(--muted);font:13px ui-monospace,monospace;overflow-wrap:anywhere}" +
	".pair{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:16px;align-items:start}" +
	"@media(max-width:900px){.pair{grid-template-columns:1fr}}" +
	"pre{margin:0;overflow:auto}.tree{font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;padding:12px;border-radius:8px;background:var(--bg);border:1px solid var(--line)}" +
	".mermaid{background:#fff;border-radius:8px;padding:8px;text-align:center}summary{cursor:pointer;color:var(--muted)}details[open] summary{margin-bottom:12px}" +
	"</style></head><body><header><h1>Esteira workflows</h1><p>Each workflow is declared once and drawn from <code>describe()</code>; each run is drawn from the monitor. Colours: green ok, red error, purple restored, pink dotted undone, dashed skipped, grey pending.</p><nav>" +
	workflows.map((name) => `<a href="#${name}">${name}</a>`).join("") +
	"</nav></header><main>" +
	sections +
	"</main>" +
	'<script type="module">import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";mermaid.initialize({startOnLoad:true,theme:"neutral",flowchart:{htmlLabels:true}});</script>' +
	"</body></html>";

const target = new URL("../.tmp/workflows.html", import.meta.url).pathname;
await Bun.write(target, html);
console.log(`\nwrote ${target}`);
