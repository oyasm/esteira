/**
 * A checkout pipe watched live: the tree redrawn on every event, a run that succeeds, a run that fails,
 * and a run that fails, is saved as a snapshot and resumed from it.
 *
 *   bun examples/checkout.ts [ok | error | resume | all] [--plain] [--fast]
 *
 * --plain prints only the final tree of each scenario (also the default when stdout is not a terminal);
 * --fast removes the artificial delays of the steps.
 */
import { failureOf, pipe, type Snapshot } from "../src/index";
import { monitor, renderTree, toMermaid } from "../src/observe";

// ---------- arguments ----------

const argv: readonly string[] =
	(globalThis as { process?: { argv?: string[] } }).process?.argv?.slice(2) ??
	[];
const plain =
	argv.includes("--plain") ||
	!(globalThis as { process?: { stdout?: { isTTY?: boolean } } }).process
		?.stdout?.isTTY;
const fast = argv.includes("--fast");
const scenario = argv.find((arg) => !arg.startsWith("--")) ?? "all";

const delay = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, fast ? 0 : ms));

// ---------- the domain ----------

interface Input {
	userId: string;
	method: "pix" | "card";
}
interface User {
	id: string;
	tenant: string;
	cardNumber: string;
}
interface Orders {
	method: "pix" | "card";
	total: number;
}
interface Payment {
	id: string;
	via: "pix" | "card";
}
interface Receipt {
	receipt: string;
	total: number;
}

class CardDeclined extends Error {
	override name = "CardDeclined";
}

/** How many times each function ran, to show that resume does not run completed steps again. */
const calls = { user: 0, placedAt: 0, raw: 0, orders: 0, auth: 0, capture: 0 };
/** Whether the card is declined; the resume scenario fixes it between the two runs. */
let declineCard = true;

async function findUser(id: string): Promise<User> {
	calls.user++;
	await delay(120);
	return { id, tenant: "acme", cardNumber: "4111111111111111" };
}

const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
	{
		raw: async (s, ctx) => {
			calls.raw++;
			await delay(300);
			return { score: s.input.id.length * 20, tenant: ctx.parent.user.tenant };
		},
	},
	{ profile: (s) => ({ score: s.raw.score }) },
);

const pay = pipe<Orders, Payment>("pay")(
	{
		auth: async (s) => {
			calls.auth++;
			await delay(150);
			return `auth-${s.input.total}`;
		},
	},
	{
		capture: async (s): Promise<Payment> => {
			calls.capture++;
			await delay(150);
			if (declineCard) throw new CardDeclined("insufficient funds");
			return { id: `card-${s.input.total}`, via: "card" };
		},
	},
);

const checkout = pipe<Input, Receipt>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{
		// A Date does not survive JSON: encode/decode turn it into plain data in snapshots and back on resume.
		placedAt: {
			run: () => {
				calls.placedAt++;
				return new Date(Date.UTC(2026, 10, 30, 12, 0, 0));
			},
			encode: (value: Date) => value.toISOString(),
			decode: (data: string) => new Date(data),
		},
	},
	{
		parallel: {
			profile: { pipe: enrich, from: (s) => s.user },
			orders: async (s): Promise<Orders> => {
				calls.orders++;
				await delay(200);
				return { method: s.input.method, total: 42 };
			},
		},
		concurrency: 2,
	},
	{
		review: {
			when: (s) => s.profile.score < 50,
			run: async () => {
				await delay(100);
				return "approved";
			},
		},
	},
	{
		payment: {
			strategy: (s) => s.orders.method,
			cases: {
				pix: async (s): Promise<Payment> => {
					await delay(250);
					return { id: `pix-${s.orders.total}`, via: "pix" };
				},
				card: {
					run: { pipe: pay, from: (s) => s.orders },
					retry: { times: 3, delay: 200 },
					timeout: 2_000,
				},
			},
		},
	},
	{
		receipt: (s) => ({
			// After resume, placedAt is a Date again thanks to decode (a plain string has no getUTCDate).
			receipt: `${s.user.id}:${s.payment.id}:${s.placedAt.getUTCDate()}`,
			total: s.orders.total,
		}),
	},
);

// ---------- watching ----------

/** Masks card numbers wherever they appear in a captured value. */
function mask(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(mask);
	if (typeof value !== "object" || value === null) return value;
	const out: Record<string, unknown> = {};
	for (const [key, inner] of Object.entries(value)) {
		out[key] =
			key === "cardNumber" && typeof inner === "string"
				? `**** ${inner.slice(-4)}`
				: mask(inner);
	}
	return out;
}

const live = monitor();
const tree = (runId: string) =>
	renderTree(checkout.describe(), live.get(runId));

if (!plain) {
	live.subscribe((event) => {
		console.log(`\x1b[2J\x1b[H${tree(event.runId)}`);
	});
}

async function watch(name: string, input: Input): Promise<unknown> {
	const runId = `${name}-run`;
	let error: unknown;
	try {
		await checkout.run(input, {
			runId,
			observers: [live],
			capture: { redact: (value) => mask(value) },
		});
	} catch (caught) {
		error = caught;
	}
	console.log(`${plain ? "" : "\n"}== ${name} ==`);
	console.log(tree(runId));
	const user = live.get(runId)?.root.children.find((n) => n.path === "user");
	console.log(
		`user (captured, redacted): ${JSON.stringify({ status: user?.status, output: user?.output })}`,
	);
	return error;
}

// ---------- scenarios ----------

const scenarios: Record<string, () => Promise<void>> = {
	/** pix: the review is skipped and the payment takes the pix case. */
	async ok() {
		await watch("ok", { userId: "ana", method: "pix" });
	},
	/** card: capture declines on every attempt; the original error comes out unwrapped. */
	async error() {
		declineCard = true;
		const error = await watch("error", { userId: "bruno", method: "card" });
		console.log(`failureOf(error): ${JSON.stringify(failureOf(error))}`);
		console.log(
			`error instanceof CardDeclined: ${error instanceof CardDeclined}`,
		);
	},
	/**
	 * card again, with snapshots: the run fails at the capture, its last snapshot goes through JSON (as if
	 * stored in a file or a database), the card is fixed, and the run resumes from the snapshot. Completed
	 * steps end "restored" and do not run again; the resumed run keeps the runId of the snapshot.
	 */
	async resume() {
		declineCard = true;
		let last: Snapshot<typeof checkout> | undefined;
		let error: unknown;
		const first = "resume-run";
		try {
			await checkout.run(
				{ userId: "carla", method: "card" },
				{
					runId: first,
					observers: [live],
					onSnapshot: (snapshot) => {
						last = snapshot;
					},
				},
			);
		} catch (caught) {
			error = caught;
		}
		console.log(`${plain ? "" : "\n"}== resume: first run ==`);
		console.log(tree(first));
		console.log(`failed with: ${String(error)}`);
		if (!last) throw new Error("no snapshot was taken");

		const stored = JSON.stringify(last);
		const snapshot = JSON.parse(stored) as Snapshot<typeof checkout>;
		// Snapshot<P> is discriminated by `at`: once narrowed, state has the encoded type of each step.
		const placedAt =
			snapshot.at === "payment" ? snapshot.state.placedAt : undefined;
		console.log(
			`snapshot: at=${snapshot.at} runId=${snapshot.runId} placedAt=${JSON.stringify(placedAt)} (${stored.length} bytes of JSON)`,
		);

		declineCard = false;
		const before = { ...calls };
		const receipt = await checkout.resume(snapshot, { observers: [live] });
		const view = live.get(snapshot.runId);
		console.log(`\n== resume: resumed run ==`);
		console.log(tree(snapshot.runId));
		console.log(`receipt: ${JSON.stringify(receipt)}`);
		console.log(
			`runId: first=${first} resumed=${view?.runId} (resumed: ${view?.resumed})`,
		);
		const ranAgain = Object.fromEntries(
			Object.entries(calls).map(([name, n]) => [
				name,
				n - before[name as keyof typeof calls],
			]),
		);
		console.log(`calls during resume: ${JSON.stringify(ranAgain)}`);
		console.log(`\n== resume: toMermaid ==`);
		console.log(toMermaid(checkout.describe(), view));
	},
};

const order = scenario === "all" ? ["ok", "error", "resume"] : [scenario];
for (const name of order) {
	const run = scenarios[name];
	if (!run) {
		console.error(`unknown scenario "${name}": use ok, error, resume or all`);
		const proc = (globalThis as { process?: { exitCode?: number } }).process;
		if (proc) proc.exitCode = 1;
		break;
	}
	await run();
}
