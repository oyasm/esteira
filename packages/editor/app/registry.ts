/**
 * The in-memory registry of the example app: one function for each name of the example manifest, so the
 * spec in the editor can be run with pipe.fromJSON. Layer: editor (example)
 */
import { pipe } from "esteira";
import type { Registry } from "esteira/spec";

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
		approve: (payload: unknown) => payload,
	},
	pipes: { enrich: pipe("enrich")({ score: () => later(3) }) },
	codecs: {},
	retryWhen: { transient: () => true },
};
