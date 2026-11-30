/**
 * The in-memory registry of the example app: one function for each name of the example manifest, so the
 * spec in the editor can be built with pipe.fromJSON by the example server. Its `approve` is the validate of the wait. Layer: editor (example)
 */
import { pipe } from "@esteira/core";
import type { Registry } from "@esteira/core/spec";

const later = <T>(value: T, ms = 150) =>
	new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

export const registry: Registry = {
	functions: {
		findUser: (id: unknown) => later({ id: String(id ?? "u1"), score: 3 }),
		fetchOrders: () => later({ method: "pix", items: [10, 20, 30] }),
		review: () => later("reviewed"),
		payPix: () => later({ paid: "pix" }),
		payCard: () => later({ paid: "card" }),
		payManual: () => later({ paid: "manual" }),
		charge: (amount: unknown) => later(Number(amount) || 0, 80),
		refund: () => undefined,
		approve: (payload: unknown) => {
			if (typeof payload !== "object" || payload === null)
				throw new TypeError("the answer must be an object");
			if (!("approved" in payload) || typeof payload.approved !== "boolean")
				throw new TypeError("approved (boolean) is required");
			return { approved: payload.approved };
		},
	},
	pipes: { enrich: pipe("enrich")({ score: () => later(3) }) },
	codecs: {},
	retryWhen: { transient: () => true },
};
