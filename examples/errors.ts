/**
 * How to find out what went wrong in a pipe: one scenario per kind of failure. For each, the tree and the
 * diagram of the run, and the diagnosis read from the error (failureOf) and from the monitor.
 *
 *   bun examples/errors.ts            # prints the diagnoses and writes .tmp/errors.html
 */
import { EsteiraError, failureOf, pipe } from "../src/index";
import {
	type Description,
	type MonitorNode,
	monitor,
	type RunView,
	renderTree,
	toMermaid,
} from "../src/observe";
import { fromJSON } from "../src/spec/index";

const wait = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

class InsufficientFunds extends Error {
	override name = "InsufficientFunds";
	constructor(
		readonly balance: number,
		readonly needed: number,
	) {
		super(`balance ${balance} is below ${needed}`);
	}
}

// ---------- the pipes that fail ----------

interface Transfer {
	from: string;
	to: string;
	amount: number;
	channel: string;
}

const debit = pipe<{ account: string; amount: number }, { balance: number }>(
	"debit",
)(
	{
		balance: async (s) => {
			await wait(10);
			return s.input.account === "poor" ? 20 : 500;
		},
	},
	{
		withdraw: (s) => {
			if (s.balance < s.input.amount)
				throw new InsufficientFunds(s.balance, s.input.amount);
			return { balance: s.balance - s.input.amount };
		},
	},
);

let ledgerFailures = 0;

const transfer = pipe<Transfer, { receipt: string }>("transfer")(
	{
		parallel: {
			sender: async (s) => {
				await wait(15);
				return { id: s.input.from, limit: 1000 };
			},
			receiver: async (s) => {
				await wait(s.input.to === "slow" ? 300 : 20);
				if (s.input.to === "ghost") throw new Error("account not found");
				return { id: s.input.to };
			},
			fraud: {
				run: async (s) => {
					await wait(s.input.to === "slow" ? 300 : 25);
					return { score: s.input.amount > 900 ? 90 : 5 };
				},
				timeout: 120,
			},
		},
	},
	{
		fee: {
			strategy: (s) => s.input.channel as "pix" | "ted",
			cases: { pix: () => 0, ted: () => 8 },
		},
	},
	{
		debit: {
			pipe: debit,
			from: (s) => {
				if (s.fraud.score > 80) throw new Error("blocked by fraud score");
				return { account: s.sender.id, amount: s.input.amount + s.fee };
			},
		},
	},
	{
		ledger: {
			run: async () => {
				await wait(10);
				if (ledgerFailures-- > 0) throw new Error("ledger unavailable");
				return "entry-1";
			},
			retry: { times: 2, delay: 5 },
		},
	},
	{ receipt: (s) => ({ receipt: `${s.ledger}:${s.debit.balance}` }) },
);

const pricing = pipe.sync<{ price: number }, number>("pricing")(
	{ net: (s) => s.input.price * 0.9 },
	{
		// Typed as sync, but returns a promise at runtime (for example, a dependency that became async).
		tax: (() => Promise.resolve(3)) as unknown as () => number,
	},
	{ total: (s) => s.net + s.tax },
);

class RefundUnavailable extends Error {
	override name = "RefundUnavailable";
}

/** A saga whose last step fails and whose refund fails too: the other undos still run. */
const subscribe = pipe<{ user: string; plan: string }, string>("subscribe")(
	{
		account: {
			run: async (s) => {
				await wait(3);
				return `acc-${s.input.user}`;
			},
			undo: async (account: string) => {
				await wait(2);
				return `closed ${account}`;
			},
		},
	},
	{
		charge: {
			run: async (s) => ({ id: `ch-${s.input.plan}`, amount: 30 }),
			undo: async (paid: { id: string }) => {
				await wait(2);
				throw new RefundUnavailable(`refund of ${paid.id} is down`);
			},
		},
	},
	{
		provision: async () => {
			await wait(3);
			throw new Error("no capacity in the region");
		},
	},
);

// ---------- diagnosis ----------

interface Case {
	title: string;
	how: string;
	description?: Description;
	run?: RunView;
	facts: [string, string][];
}

const live = monitor();
const cases: Case[] = [];

const find = (node: MonitorNode, path: string): MonitorNode | undefined =>
	node.path === path
		? node
		: node.children.map((child) => find(child, path)).find(Boolean);

const statuses = (node: MonitorNode, out: string[] = []): string[] => {
	if (node.path !== "" && node.status !== "ok" && node.status !== "pending")
		out.push(`${node.path}=${node.status}`);
	for (const child of node.children) statuses(child, out);
	return out;
};

async function diagnose(
	title: string,
	how: string,
	description: Description,
	run: (options: {
		runId: string;
		observers: [typeof live];
		capture: true;
	}) => unknown,
	expected: (error: unknown) => string,
): Promise<void> {
	const runId = title;
	let error: unknown;
	try {
		await run({ runId, observers: [live], capture: true });
	} catch (caught) {
		error = caught;
	}
	const view = live.get(runId);
	const failure = failureOf(error);
	const failed =
		view?.failedAt === undefined ? undefined : find(view.root, view.failedAt);
	const facts: [string, string][] = [
		["error", String(error)],
		["EsteiraError code", expected(error)],
		["failureOf(error).path", failure?.path ?? "(none)"],
		["failureOf(error).phase", failure?.phase ?? "(none)"],
		["failureOf(error).attempt", String(failure?.attempt ?? "(none)")],
		["failureOf(error).pipe", failure?.pipe ?? "(none)"],
		["monitor: failedAt", view?.failedAt ?? "(no node failed)"],
		["monitor: attempts of that node", String(failed?.attempts ?? "-")],
		[
			"monitor: what that node received",
			failed && "input" in failed
				? JSON.stringify(failed.input)
				: "(not captured)",
		],
		[
			"monitor: nodes not ok",
			statuses(view?.root ?? ({ path: "", children: [] } as never)).join(
				", ",
			) || "-",
		],
	];
	if (failure?.compensation !== undefined) {
		facts.push([
			"failureOf(error).compensation",
			failure.compensation.length === 0
				? "every undo succeeded"
				: failure.compensation
						.map((f) => `${f.path}: ${String(f.error)}`)
						.join("; "),
		]);
	}
	if (failure?.snapshot !== undefined) {
		const snapshot = failure.snapshot as { at: string | null; state: object };
		facts.push([
			"failureOf(error).snapshot",
			`at=${snapshot.at}, saved steps: ${Object.keys(snapshot.state).join(", ")}`,
		]);
	}
	cases.push({ title, how, description, run: view, facts });
}

const ok: Transfer = { from: "rich", to: "bob", amount: 100, channel: "pix" };
const d = transfer.describe();

await diagnose(
	"1. A step throws, deep in a nested pipe",
	"The original error comes out unwrapped, so instanceof works. failureOf gives the full path, through the nested pipe.",
	d,
	(o) => transfer.run({ ...ok, from: "poor" }, o),
	(e) =>
		`error instanceof InsufficientFunds: ${e instanceof InsufficientFunds}${e instanceof InsufficientFunds ? ` (balance ${e.balance}, needed ${e.needed})` : ""}`,
);

await diagnose(
	"2. A parallel branch fails",
	"The first branch to fail rejects the group. Its siblings still running are aborted, and the tree shows which.",
	d,
	(o) => transfer.run({ ...ok, to: "ghost" }, o),
	(e) => `error instanceof Error: ${e instanceof Error}`,
);

await diagnose(
	"3. A step exceeds its timeout",
	"EsteiraError with code timeout carries the path and the limit. The node ends as timeout, not error.",
	d,
	(o) => transfer.run({ ...ok, to: "slow" }, o),
	(e) =>
		`code: ${e instanceof EsteiraError ? e.code : "-"}${e instanceof EsteiraError && e.code === "timeout" ? ` (path ${e.details.path}, ${e.details.timeout}ms)` : ""}`,
);

await diagnose(
	"4. A strategy has no case for the key",
	"The selector returned a key outside the declared cases. The phase is choice: the failure is in choosing, not in a step.",
	d,
	(o) => transfer.run({ ...ok, channel: "boleto" }, o),
	(e) =>
		`code: ${e instanceof EsteiraError ? e.code : "-"}${e instanceof EsteiraError && e.code === "unmatched-case" ? ` (key ${e.details.key})` : ""}`,
);

await diagnose(
	"5. The from of a mounted pipe throws",
	"The nested pipe never started. The phase is select: the failure is in building its entry.",
	d,
	(o) => transfer.run({ ...ok, amount: 950 }, o),
	(e) => `error instanceof Error: ${e instanceof Error}`,
);

ledgerFailures = 5;
await diagnose(
	"6. Retries run out",
	"attempt is the attempt that gave up (times: 2 means 3 attempts). The tree shows attempts on the node.",
	d,
	(o) => transfer.run(ok, o),
	(e) => `error instanceof Error: ${e instanceof Error}`,
);

ledgerFailures = 5;
await diagnose(
	"7. A step fails and there is a snapshot to resume from",
	"With onSnapshot, failureOf(error).snapshot is the last snapshot: where to resume and which steps are saved.",
	d,
	(o) => transfer.run(ok, { ...o, onSnapshot: () => {} }),
	(e) => `error instanceof Error: ${e instanceof Error}`,
);

ledgerFailures = 0;
await diagnose(
	"8. Saving the snapshot fails",
	"onSnapshot threw after the fee step. The run stops before the next step; the phase is snapshot and the path is the step just completed.",
	d,
	(o) =>
		transfer.run(ok, {
			...o,
			onSnapshot: (snapshot) => {
				if (snapshot.at === "debit") throw new Error("disk full");
			},
		}),
	(e) => `error instanceof Error: ${e instanceof Error}`,
);

await diagnose(
	"9. A promise shows up in a sync pipe",
	"A sync pipe cannot wait. EsteiraError with code sync-violation names the node and the reason.",
	pricing.describe(),
	(o) => pricing.run({ price: 100 }, o),
	(e) =>
		`code: ${e instanceof EsteiraError ? e.code : "-"}${e instanceof EsteiraError && e.code === "sync-violation" ? ` (reason ${e.details.reason})` : ""}`,
);

await diagnose(
	"10. A step fails, the run compensates, and an undo fails too",
	"The run undoes what completed, last first, and still rejects with the original error. The refund that failed does not stop closing the account: it is listed in failureOf(error).compensation; the account ends undone, the charge stays ok.",
	subscribe.describe(),
	(o) => subscribe.run({ user: "ana", plan: "pro" }, o),
	(e) =>
		`error instanceof Error: ${e instanceof Error} (the provision error, not the refund one)`,
);

// ---------- errors before any run ----------

try {
	// Types reject this; the cast simulates a pipe assembled dynamically.
	(pipe<number>("broken") as unknown as (...stages: unknown[]) => unknown)(
		{ load: () => 1 },
		{ load: () => 2 },
	);
} catch (error) {
	cases.push({
		title: "11. A malformed declaration",
		how: "Caught where the pipe is declared, before any run. EsteiraError with code declaration has details.code, the pipe and the path.",
		facts: [
			["error", String(error)],
			[
				"EsteiraError code",
				`code: ${error instanceof EsteiraError ? error.code : "-"}`,
			],
			...(error instanceof EsteiraError && error.code === "declaration"
				? ([
						["details.code", error.details.code],
						["pipe", error.details.pipe],
						["path", error.details.path],
					] as [string, string][])
				: []),
		],
	});
}

try {
	fromJSON(
		{
			name: "from-json",
			stages: [
				{ user: { use: "findUser" } },
				{ user: { use: "loadOrders" } },
				{ total: { use: "sum", from: "$orders.items" } },
			],
		} as never,
		{ functions: { findUser: () => ({ id: 1 }) } } as never,
	);
} catch (error) {
	cases.push({
		title: "12. An invalid JSON spec",
		how: "Validated when loaded. EsteiraError with code invalid-spec lists every problem at once, each with a JSON pointer.",
		facts: [
			["error", String(error)],
			[
				"EsteiraError code",
				`code: ${error instanceof EsteiraError ? error.code : "-"}`,
			],
			...(error instanceof EsteiraError && error.code === "invalid-spec"
				? error.details.issues.map((issue, index): [string, string] => [
						`issue ${index + 1}`,
						`${issue.code} at ${issue.pointer}: ${issue.message}`,
					])
				: []),
		],
	});
}

// ---------- output ----------

for (const item of cases) {
	console.log(`\n== ${item.title} ==`);
	if (item.description) console.log(renderTree(item.description, item.run));
	for (const [key, value] of item.facts)
		console.log(`  ${key.padEnd(34)}${value}`);
}

const escapeHtml = (text: string) =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const sections = cases
	.map((item) => {
		const facts =
			"<table>" +
			item.facts
				.map(
					([key, value]) =>
						`<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(value)}</td></tr>`,
				)
				.join("") +
			"</table>";
		const drawn = item.description
			? '<div class="pair"><pre class="mermaid">' +
				escapeHtml(toMermaid(item.description, item.run)) +
				'</pre><pre class="tree">' +
				escapeHtml(renderTree(item.description, item.run)) +
				"</pre></div>"
			: "";
		return `<article><h2>${escapeHtml(item.title)}</h2><p>${escapeHtml(item.how)}</p>${facts}${drawn}</article>`;
	})
	.join("\n");

const html =
	'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
	"<title>Esteira: finding errors</title><style>" +
	":root{color-scheme:light dark;--bg:#fafafa;--fg:#1c1c1e;--muted:#6b6b70;--card:#fff;--line:#e3e3e6}" +
	"@media(prefers-color-scheme:dark){:root{--bg:#131316;--fg:#ececf0;--muted:#9a9aa2;--card:#1c1c21;--line:#2c2c33}}" +
	"body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}" +
	"header,main{max-width:1280px;margin:0 auto;padding:24px}header h1{margin:0 0 4px;font-size:26px}" +
	"article{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin:18px 0}" +
	"h2{margin:0 0 4px;font-size:18px}article>p{margin:0 0 12px;color:var(--muted)}" +
	"table{border-collapse:collapse;margin:0 0 14px;font:13px ui-monospace,SFMono-Regular,Menlo,monospace;width:100%}" +
	"th,td{text-align:left;padding:4px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{white-space:nowrap;font-weight:600;width:1%}td{overflow-wrap:anywhere}" +
	".pair{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:16px;align-items:start}" +
	"@media(max-width:900px){.pair{grid-template-columns:1fr}}" +
	"pre{margin:0;overflow:auto}.tree{font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;padding:12px;border-radius:8px;background:var(--bg);border:1px solid var(--line)}" +
	".mermaid{background:#fff;border-radius:8px;padding:8px;text-align:center}" +
	"</style></head><body><header><h1>Esteira: finding errors</h1><p>One scenario per kind of failure. The table is what the code can read from the error and from the monitor; the drawing is the same run.</p></header><main>" +
	sections +
	'</main><script type="module">import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";mermaid.initialize({startOnLoad:true,theme:"neutral",flowchart:{htmlLabels:true}});</script></body></html>';

const target = new URL("../.tmp/errors.html", import.meta.url).pathname;
await Bun.write(target, html);
console.log(`\nwrote ${target}`);
