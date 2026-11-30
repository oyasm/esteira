import { codec, pipe } from "./index";

type User = { id: string; tenant: string };
type Orders = { method: "pix" | "card"; total: number };

export const order: Orders = { method: "pix", total: 1 };
export const findUser = async (id: string): Promise<User> => ({
	id,
	tenant: "t",
});
export const fetchOrders = async (s: { user: User }): Promise<Orders> => ({
	method: "card",
	total: s.user.id.length,
});
export const awaitReview = async (s: { user: User }) => ({ by: s.user.id });
export const payPix = async (s: { orders: Orders }) => ({
	ok: s.orders.total > 0,
});

export const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
	{ raw: (s, ctx) => ({ n: s.input.id.length, t: ctx.parent.user.tenant }) },
	{ profile: (s) => ({ score: s.raw.n }) },
);
export const pay = pipe<Orders, { ok: boolean }>("pay")(
	{ auth: (s) => s.input.total > 0 },
	{ capture: (s) => ({ ok: s.auth }) },
);
export const stampCodec = codec(
	(v: Date) => v.toISOString(),
	(x) => new Date(x),
);

export function makeCheckout() {
	return pipe<{ userId: string }, { id: string }>("checkout")(
		{ user: (s) => findUser(s.input.userId) },
		{
			parallel: {
				profile: { pipe: enrich, from: (s) => s.user },
				orders: fetchOrders,
			},
			concurrency: 2,
		},
		{ review: { when: (s) => s.profile.score < 50, then: awaitReview } },
		{
			payment: {
				strategy: (s) => s.orders.method,
				cases: {
					pix: payPix,
					card: {
						run: { pipe: pay, from: (s) => s.orders },
						retry: { times: 3, delay: 200 },
						timeout: 2_000,
					},
				},
			},
		},
		{ receipt: (s) => ({ id: s.user.id }) },
	);
}
