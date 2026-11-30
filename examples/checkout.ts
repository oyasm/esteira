/**
 * A checkout pipe watched live: the tree redrawn on every event, a run that succeeds and a run that fails.
 *
 *   bun examples/checkout.ts [ok | error | resume | all] [--plain] [--fast]
 *
 * --plain prints only the final tree of each scenario (also the default when stdout is not a terminal);
 * --fast removes the artificial delays of the steps.
 */
import { failureOf, monitor, pipe, renderTree } from "../src/index";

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

async function findUser(id: string): Promise<User> {
	await delay(120);
	return { id, tenant: "acme", cardNumber: "4111111111111111" };
}

const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
	{
		raw: async (s, ctx) => {
			await delay(300);
			return { score: s.input.id.length * 20, tenant: ctx.parent.user.tenant };
		},
	},
	{ profile: (s) => ({ score: s.raw.score }) },
);

const pay = pipe<Orders, Payment>("pay")(
	{
		auth: async (s) => {
			await delay(150);
			return `auth-${s.input.total}`;
		},
	},
	{
		capture: async (): Promise<Payment> => {
			await delay(150);
			throw new CardDeclined("insufficient funds");
		},
	},
);

const checkout = pipe<Input, Receipt>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{
		parallel: {
			profile: { pipe: enrich, from: (s) => s.user },
			orders: async (s): Promise<Orders> => {
				await delay(200);
				return { method: s.input.method, total: 42 };
			},
		},
		concurrency: 2,
	},
	{
		review: {
			when: (s) => s.profile.score < 50,
			then: async () => {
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
			receipt: `${s.user.id}:${s.payment.id}`,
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
		const error = await watch("error", { userId: "bruno", method: "card" });
		console.log(`failureOf(error): ${JSON.stringify(failureOf(error))}`);
		console.log(
			`error instanceof CardDeclined: ${error instanceof CardDeclined}`,
		);
	},
	/**
	 * Stage B (0.2) goes here: record snapshots with onSnapshot, fail once, resume from the last snapshot
	 * (nodes already done show as restored) and print toMermaid of the resumed run.
	 */
	async resume() {
		console.log("resume: available from 0.2 (snapshots)");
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
