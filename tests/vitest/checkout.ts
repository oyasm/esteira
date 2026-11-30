// A checkout pipe written as a user of esteira would write it. The specs swap its slow or failing parts.
import { pipe } from "@esteira/core";

export interface User {
	id: string;
	tenant: string;
}
export interface Orders {
	method: "pix" | "card";
	total: number;
}
export interface Payment {
	id: string;
}

export class CardDeclined extends Error {
	override name = "CardDeclined";
}

export interface Services {
	findUser(id: string): Promise<User>;
	score(user: User): Promise<number>;
	fetchOrders(user: User): Promise<Orders>;
	payPix(orders: Orders): Promise<Payment>;
	capture(orders: Orders): Promise<Payment>;
}

export const services: Services = {
	findUser: async (id) => ({ id, tenant: "acme" }),
	score: async () => 80,
	fetchOrders: async () => ({ method: "pix", total: 10 }),
	payPix: async () => ({ id: "pix-1" }),
	capture: async () => ({ id: "card-1" }),
};

export function makeCheckout(api: Services = services) {
	const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
		{ raw: (s) => api.score(s.input) },
		{ profile: (s) => ({ score: s.raw }) },
	);
	const pay = pipe<Orders, Payment>("pay")(
		{ auth: (s) => `auth-${s.input.total}` },
		{ capture: (s) => api.capture(s.input) },
	);
	return pipe<{ userId: string }, { receipt: string }>("checkout")(
		{ user: (s) => api.findUser(s.input.userId) },
		{
			parallel: {
				profile: { pipe: enrich, from: (s) => s.user },
				orders: (s) => api.fetchOrders(s.user),
			},
			concurrency: 2,
		},
		{ review: { when: (s) => s.profile.score < 50, run: () => "manual" } },
		{
			payment: {
				strategy: (s) => s.orders.method,
				cases: {
					pix: (s) => api.payPix(s.orders),
					card: {
						run: { pipe: pay, from: (s) => s.orders },
						retry: { times: 2, delay: 200 },
						timeout: 2_000,
					},
				},
			},
		},
		{ receipt: (s) => ({ receipt: `${s.user.id}:${s.payment.id}` }) },
	);
}
