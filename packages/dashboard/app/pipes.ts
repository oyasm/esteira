/**
 * The example pipes of the standalone dashboard: an approval, a map and a failure that compensates.
 * Layer: dashboard (app)
 */
import { pipe } from "@esteira/core";

const wait = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The answer the refund approval takes (and the form the dashboard offers for it). */
export interface Decision {
	approved: boolean;
	reviewer: string;
}

/** A refund that stops at an approval until someone answers it. */
export const refund = pipe<{ orderId: string; amount: number }, string>(
	"refund",
)(
	{
		load: async (s) => {
			await wait(150);
			return { orderId: s.input.orderId, amount: s.input.amount };
		},
	},
	{
		approval: {
			wait: {
				data: (s) => ({ orderId: s.load.orderId, amount: s.load.amount }),
				validate: (raw): Decision => {
					const answer = raw as Partial<Decision>;
					if (typeof answer.approved !== "boolean" || !answer.reviewer)
						throw new TypeError("approved (boolean) and reviewer are required");
					return { approved: answer.approved, reviewer: answer.reviewer };
				},
			},
		},
	},
	{
		pay: (s) => {
			if (!s.approval.approved)
				throw new Error(`refused by ${s.approval.reviewer}`);
			return `refunded ${s.load.amount} for ${s.load.orderId}`;
		},
	},
);

const resize = pipe<string, string>("resize")({
	work: async (s) => {
		await wait(120);
		return `${s.input}@2x`;
	},
});

/** A map over images: one item at a time, each one a nested pipe. */
export const thumbnails = pipe<{ images: string[] }, string[]>("thumbnails")({
	items: { map: (s) => s.input.images, run: resize },
});

/** A saga whose last step fails: cancel it from the dashboard to run the undos. */
export const booking = pipe<{ trip: string }, string>("booking")(
	{
		reserve: {
			run: async (s) => {
				await wait(100);
				return { seat: `${s.input.trip}-12A` };
			},
			undo: async () => wait(60),
		},
	},
	{
		charge: {
			run: async (s) => {
				await wait(100);
				return { id: `ch-${s.reserve.seat}` };
			},
			undo: async () => wait(60),
		},
	},
	{
		ship: async () => {
			await wait(100);
			throw new Error("carrier unavailable");
		},
	},
);
